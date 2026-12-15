import {randomUUID} from 'node:crypto';
import crypto from 'node:crypto';
const host = 'https://app.sandbox.midtrans.com';
function requireTest(condition, status = 400) {
    if (!condition) throw Object.assign(Error('Sandbox unavailable or request invalid'), {status});
}
export async function sandbox({owner, uid, body, kv, key, request = fetch}) {
    requireTest(owner && uid, 403);
    requireTest(key?.startsWith('SB-Mid-server-'), 503);
    const headers = {Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'), Accept:'application/json', 'Content-Type':'application/json'};
    const options = {headers, redirect:'error', signal:AbortSignal.timeout(12000)};
    const record = 'aurora:sandbox:snap:' + uid;
    const previous = await kv.get(record);
    if (body.op === 'load') return previous || {};
    if (body.op === 'create') {
        requireTest(body.confirm === true && !previous, 409);
        const id = 'AUR-TEST-' + randomUUID();
        const order = {id, amount:10000, state:'creating'};
        requireTest(await kv.set(record,order,{nx:true,ex:86400}),409);
        const result = await request(host + '/snap/v1/transactions', {
            ...options, method:'POST', body:JSON.stringify({
                transaction_details:{order_id:id,gross_amount:order.amount},
                item_details:[{id:'sandbox',name:'Simulasi Aurora',quantity:1,price:order.amount}]
            })
        });
        requireTest(result.ok,502);
        const {redirect_url:url} = await result.json();
        requireTest(typeof url==='string' && url.startsWith(host+'/snap/'),502);
        const next = {...order,url,state:'checkout'};
        await kv.set(record,next,{ex:86400});
        return next;
    }
    requireTest(body.op==='status' && previous?.id && /^AUR-TEST-[a-f0-9-]{36}$/.test(previous.id));
    const res = await request('https://api.sandbox.midtrans.com/v2/'+previous.id+'/status',options);
    const data = await res.json();
    if (String(data.status_code)==='404') return {...previous,state:'waiting'};
    requireTest(res.ok && data.order_id===previous.id && data.currency==='IDR' && ['10000','10000.00'].includes(String(data.gross_amount)),502);
    const state = data.fraud_status && data.fraud_status!=='accept' ? 'review' : data.transaction_status;
    return {...previous,state};
}

// Customer payments for invoiced orders. Sandbox until MIDTRANS_ENV=production and MIDTRANS_SERVER_KEY are set.
export function payConfig(env=process.env){
    const live=env.MIDTRANS_ENV==='production';
    const key=String((live?env.MIDTRANS_SERVER_KEY:env.MIDTRANS_SANDBOX_SERVER_KEY)||'').trim();
    const ok=live?/^Mid-server-/.test(key):/^SB-Mid-server-/.test(key);
    return ok?{live,key,snap:live?'https://app.midtrans.com':'https://app.sandbox.midtrans.com',api:live?'https://api.midtrans.com':'https://api.sandbox.midtrans.com'}:null;
}
const auth=key=>({Authorization:'Basic '+Buffer.from(key+':').toString('base64'),Accept:'application/json','Content-Type':'application/json'});
export async function snapCheckout({orderId,amount,item,email},config=payConfig(),request=fetch){
    if(!config) throw Object.assign(Error('Pembayaran online belum tersedia.'),{status:503});
    const headers={...auth(config.key),'X-Override-Notification':'https://www.aurofa.com/api/midtrans-notify'};
    const res=await request(config.snap+'/snap/v1/transactions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers,body:JSON.stringify({
        transaction_details:{order_id:orderId,gross_amount:amount},
        item_details:[{id:item.id,name:item.name.slice(0,50),quantity:1,price:amount}],
        customer_details:{email},
        callbacks:{finish:'https://www.aurofa.com/portal'},
        expiry:{unit:'hours',duration:24}
    })});
    const data=await res.json().catch(()=>({}));
    if(!res.ok||typeof data.redirect_url!=='string'||!data.redirect_url.startsWith(config.snap+'/')) throw Object.assign(Error('Midtrans belum dapat dihubungi. Coba lagi.'),{status:502});
    return data.redirect_url;
}
// Paid only when Midtrans itself reports settlement (or an accepted card capture) for the exact amount in IDR.
export async function paymentStatus(orderId,amount,config=payConfig(),request=fetch){
    if(!config) return 'unavailable';
    const res=await request(config.api+'/v2/'+encodeURIComponent(orderId)+'/status',{redirect:'error',signal:AbortSignal.timeout(12000),headers:auth(config.key)});
    const data=await res.json().catch(()=>({}));
    if(String(data.status_code)==='404') return 'waiting';
    if(!res.ok||data.order_id!==orderId) return 'unknown';
    if(data.currency&&data.currency!=='IDR') return 'unknown';
    if(Math.round(Number(data.gross_amount))!==amount) return 'unknown';
    const s=data.transaction_status;
    if(s==='settlement'||(s==='capture'&&data.fraud_status==='accept')) return 'paid';
    return s||'unknown';
}
export function validSignature(n,key){
    if(!n||!key) return false;
    const expected=crypto.createHash('sha512').update(String(n.order_id)+String(n.status_code)+String(n.gross_amount)+key).digest('hex');
    return typeof n.signature_key==='string'&&n.signature_key.length===expected.length&&crypto.timingSafeEqual(Buffer.from(n.signature_key),Buffer.from(expected));
}
