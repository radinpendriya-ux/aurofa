process.env.AURORA_RESEND_ENABLED="0";
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.AURORA_SESSION_SECRET='test-only';
const {orders,eraseOrders}=await import('../api/_orders.js');
const user={id:'a',email:'a@example.com'},other={id:'b'};
function fixture(){
    const store=new Map(),sets=new Map();
    return {
        get:k=>store.get(k),del:k=>store.delete(k),
        zrange:k=>sets.get(k)||[],zrem:(k,id)=>sets.set(k,sets.get(k).filter(x=>x!==id)),
        mget:(...keys)=>keys.map(k=>store.get(k)),
        eval:(_,keys,[a,b,id])=>{
            const [k,all,mine]=keys;
            if(all){
                for(const index of [all,mine])sets.set(index,[id,...(sets.get(index)||[])]);
                store.set(k,a);
            }else{
                if(store.get(k)!==a)return 0;
                store.set(k,b);
            }
            return 1;
        }
    };
}
test('customer isolation, price validation, consent, revision conflict and deletion',async()=>{
    const db=fixture();
    const {id}=await orders(db,user,{op:'new',product:'operator',brief:'Test',amount:1});
    assert.equal((await orders(db,other,{op:'list'})).rows.length,0);
    const quote={op:'quote',id,scope:'Friday',version:1,amount:250000};
    await assert.rejects(orders(db,user,quote),{status:403});
    await assert.rejects(orders(db,user,{...quote,amount:100},true),{status:400});
    await orders(db,other,quote,true);
    const accept={op:'accept',id,version:2};
    await assert.rejects(orders(db,other,accept),{status:404});
    await orders(db,user,accept);
    await assert.rejects(orders(db,user,accept),{status:409});
    await orders(db,other,{op:'progress',id,version:3,note:'Delivered',done:true},true);
    const [row]=(await orders(db,user,{op:'list'})).rows;
    assert.ok(row.invoiceAt);
    assert.equal(row.state,'Selesai');
    assert.equal(row.amount,250000);
    await eraseOrders(db,user.id);
    assert.equal((await orders(db,other,{op:'list'},true)).rows.length,0);
});
test('interest creates no charge, unknown plans rejected',async()=>{
    const db=fixture();
    const body={op:'new',product:'crm',brief:'pilot'};
    await assert.rejects(orders(db,user,{...body,product:'constructor'}),{status:400});
    const {id}=await orders(db,user,body);
    await assert.rejects(orders(db,user,{op:'quote',id,version:1,amount:999999},true),{status:403});
    await orders(db,user,{op:'cancel',id,version:1});
    assert.equal((await orders(db,user,{op:'list'})).rows[0].amount,undefined);
});
test('transactional emails are opt-in and only use a controlled template',async()=>{
    const {notify}=await import('../api/_notify.js');
    let sent;
    const send=async(url,options)=>{sent=options;return {ok:true}};
    assert.equal(await notify('new','test@example.org','ref',send,{}),'disabled');
    assert.equal(sent,undefined);
    const config={RESEND_API_KEY:'fixture',AURORA_RESEND_ENABLED:'1'};
    assert.equal(await notify('quote','test@example.org','ref',send,config),'accepted');
    assert.equal(sent.headers['Idempotency-Key'],'quote-ref');
    assert.equal(JSON.parse(sent.body).to[0],'test@example.org');
    assert.ok(!sent.body.includes('fixture'));
    await notify('admin','test@example.org','ref',send,config);
    assert.equal(JSON.parse(sent.body).to[0],'admin@aurofa.com');
});
