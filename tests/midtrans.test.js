import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sandbox} from '../api/_midtrans.js';
test('owner only, fixed sandbox order, no duplicates, verify amount and provider',async()=>{
    let stored, calls=0;
    const kv={get:async()=>stored,set:async(k,v)=>stored=v};
    const opts={uid:'fixture',owner:true,key:'SB-Mid-server-test',kv,body:{op:'create',confirm:true},request:async(url,opts)=>{
        calls++;
        assert.equal(url,'https://app.sandbox.midtrans.com/snap/v1/transactions');
        assert.equal(JSON.parse(opts.body).transaction_details.gross_amount,10000);
        return Response.json({redirect_url:'https://app.sandbox.midtrans.com/snap/v2/vtweb/test'});
    }};
    for(const change of [{owner:false},{key:'production'},{body:{op:'create'}}])await assert.rejects(sandbox({...opts,...change}));
    assert.equal(calls,0);
    const order=await sandbox(opts);
    await assert.rejects(sandbox(opts));
    assert.equal(calls,1);
    const status=extra=>sandbox({...opts,body:{op:'status'},request:async()=>Response.json({order_id:order.id,currency:'IDR',gross_amount:'10000.00',transaction_status:'settlement',...extra})});
    await assert.rejects(status({gross_amount:'1'}));
    await assert.rejects(status({order_id:'other'}));
    assert.equal((await status({})).state,'settlement');
    assert.equal((await status({fraud_status:'challenge'})).state,'review');
});
