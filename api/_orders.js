import {notify} from './_notify.js';
import {randomUUID} from 'node:crypto';
import {seal,unseal} from './_accounts.js';
import {services,plans} from '../assets/catalog.js';
import {snapCheckout,paymentStatus,payConfig} from './_midtrans.js';

const all='orders:v1';
const mine=uid=>all+':by:'+uid;
const key=id=>all+':item:'+id;
const productName=p=>(services[p]||plans[p])[0];
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
function field(s,n=1200){
    if(typeof s!=='string'||!s.trim()||s.length>n) fail(400,'Periksa kembali isian Anda.');
    return s.trim();
}
const create=`
if redis.call('exists',KEYS[1])==1 then return 0 end
if redis.call('incr',KEYS[4])==1 then redis.call('expire',KEYS[4],86400) end
if tonumber(redis.call('get',KEYS[4]))>10 then return -1 end
redis.call('set',KEYS[1],ARGV[1])
for i=2,3 do redis.call('zadd',KEYS[i],ARGV[2],ARGV[3]) end
return 1`;
const replace=`
if redis.call('get',KEYS[1])~=ARGV[1] then return 0 end
redis.call('set',KEYS[1],ARGV[2])
return 1`;
// Fixed-price online sessions are invoiced as soon as they are ordered; projects wait for a written quote.
export const SESSION_LIMIT=1500000;
export const SESSION_SCOPE='Satu sesi daring melalui Google Meet. Jadwal dikonfirmasi Aurora melalui email dalam satu hari kerja setelah pembayaran. Pembatalan sebelum sesi: dana dikembalikan penuh.';
const realPay={checkout:snapCheckout,status:paymentStatus,config:()=>payConfig()};
const payable=row=>row.invoiceAt&&!row.paidAt&&['Disepakati','Dikerjakan'].includes(row.state);
async function save(db,old,row){
    if(!await db.eval(replace,[key(row.id)],[old,seal(row)])) fail(409,'Data berubah. Muat ulang halaman.');
}
// Midtrans order ids are '<order uuid>-<attempt>'. Paid only after Midtrans confirms the exact amount.
export async function settle(db,orderId,pay=realPay){
    const m=/^([a-f0-9-]{36})-(\d{1,2})$/.exec(String(orderId||''));
    if(!m) return 'ignored';
    const old=await db.get(key(m[1])),row=unseal(old);
    if(!row||!row.payment||Number(m[2])>row.payment.n) return 'ignored';
    if(row.paidAt) return 'paid';
    const state=await pay.status(orderId,row.amount,pay.config());
    if(state!=='paid'){console.warn('midtrans status',orderId,state);return state}
    const now=Date.now();
    row.paidAt=now;row.paidRef=orderId;
    row.history.push({time:now,state:'Dibayar',by:'Midtrans',note:''});
    row.version++;
    if(!await db.eval(replace,[key(row.id)],[old,seal(row)])) return unseal(await db.get(key(row.id)))?.paidAt?'paid':'retry';
    await Promise.all([notify('paid',row.email,row.id),notify('admin',null,row.id+'-paid')]);
    return 'paid';
}
export async function orders(db,user,body,admin=false,pay=realPay){
    if(!user?.id) fail(401,'Masuk dahulu.');
    const {op,id}=body;
    const now=Date.now();
    if(op==='list'){
        const start=Number.isSafeInteger(body.offset)&&body.offset>=0?body.offset:0;
        const ids=await db.zrange(admin?all:mine(user.id),start,start+25,{rev:true});
        const rows=ids.length?await db.mget(...ids.slice(0,25).map(key)):[];
        return {email:admin?null:user.email,more:ids.length>25,payMode:pay.config()?(pay.config().live?'live':'sandbox'):null,rows:rows.map(v=>unseal(v)).filter(r=>r&&(admin||r.uid===user.id))};
    }
    if(op==='new'&&!admin){
        const product=field(body.product,40);
        const interest=Object.hasOwn(plans,product);
        if(!interest&&!Object.hasOwn(services,product)) fail(400,'Layanan tidak tersedia.');
        const row={uid:user.id,email:user.email,id:randomUUID(),product,brief:field(body.brief),created:now,
            version:1,state:interest?'Minat':'Diajukan',history:[]};
        if(!interest&&services[product][1]<SESSION_LIMIT)Object.assign(row,{state:'Disepakati',amount:services[product][1],scope:SESSION_SCOPE,invoiceAt:now});
        const result=await db.eval(create,[key(row.id),all,mine(user.id),mine(user.id)+':limit'],[seal(row),now,row.id]);
        if(result!==1) fail(429,'Batas pengajuan tercapai. Hubungi admin@aurofa.com.');
        await Promise.all([notify('new',row.email,row.id),notify('admin',null,row.id)]);
        return {id:row.id};
    }
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)) fail(400,'Nomor tidak valid.');
    const old=await db.get(key(id)),row=unseal(old);
    if(!row||row.id!==id||(!admin&&row.uid!==user.id)) fail(404,'Pesanan tidak ditemukan.');
    if(op==='pay'&&!admin){
        if(!payable(row)) fail(403,'Tagihan ini tidak dapat dibayar.');
        const config=pay.config();
        if(!config) fail(503,'Pembayaran online belum tersedia.');
        if(row.payment&&row.payment.live===config.live&&now-row.payment.at<23*3600e3) return {url:row.payment.url};
        const n=(row.payment?.n||0)+1;
        if(n>20) fail(429,'Hubungi admin@aurofa.com untuk pembayaran.');
        const orderId=row.id+'-'+n;
        const url=await pay.checkout({orderId,amount:row.amount,item:{id:row.product,name:productName(row.product)},email:row.email},config);
        row.payment={n,orderId,url,at:now,live:config.live};
        row.version++;
        await save(db,old,row);
        return {url};
    }
    if(op==='check'){
        if(row.payment&&!row.paidAt)await settle(db,row.payment.orderId,pay);
        return {id};
    }
    if(body.version!==row.version) fail(409,'Data berubah. Muat ulang halaman.');
    if(admin&&op==='quote'&&row.state==='Diajukan'){
        const price=services[row.product][1];
        if(!Number.isSafeInteger(body.amount)||body.amount<price||body.amount>1e12||(price<1500000&&body.amount!==price)) fail(400,'Periksa harga layanan.');
        row.amount=body.amount;
        row.scope=field(body.scope);
        row.state='Penawaran';
    }else if(!admin&&op==='accept'&&row.state==='Penawaran'){
        row.state='Disepakati';
        row.invoiceAt=now;
    }else if(op==='cancel'&&(['Minat','Diajukan','Penawaran'].includes(row.state)||(!admin&&row.state==='Disepakati'&&!row.paidAt&&row.scope===SESSION_SCOPE))){
        row.state='Dibatalkan';
    }else if(admin&&op==='progress'&&['Disepakati','Dikerjakan'].includes(row.state)){
        row.state=body.done?'Selesai':'Dikerjakan';
        row.note=field(body.note,500);
    }else fail(403,'Tindakan tidak tersedia.');
    if(row.version>=100) fail(409,'Hubungi dukungan.');
    row.history.push({time:now,state:row.state,by:admin?'Aurora':'Pelanggan',note:op==='progress'?row.note:''});
    row.version++;
    if(!await db.eval(replace,[key(id)],[old,seal(row)])) fail(409,'Data berubah. Muat ulang halaman.');
    await Promise.all([notify(op,row.email,id+'-'+row.version),!admin&&notify('admin',null,id+'-'+row.version)]);
    return {id};
}
export async function eraseOrders(db,uid){
    const ids=await db.zrange(mine(uid),0,-1);
    for(const id of ids){
        await db.zrem(all,id);
        await db.del(key(id));
    }
    await db.del(mine(uid));
}
