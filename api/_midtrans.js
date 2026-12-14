import {randomUUID} from 'node:crypto';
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
