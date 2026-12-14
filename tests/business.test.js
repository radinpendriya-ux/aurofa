import {test} from 'node:test';
import assert from 'node:assert/strict';
import {business,scopes} from '../api/_business.js';
const user={id:'test',scopes:Object.values(scopes)};
const run=(op,params,google)=>business(user,{op,uid:user.id,...params},google);
test('Business resources require the correct operator and scope',async()=>{
    for(const op of ['create','read','reviews','reply','document','catalog','locations']){
        await assert.rejects(run(op,{uid:'other'}),{status:409});
        await assert.rejects(business({id:'test'},{op,uid:'test'}),{status:403});
    }
    await assert.rejects(run('read',{id:'../file'}),{status:400});
});
test('Catalog contains only product identities and sizes for 19 products',async()=>{
    const result=await run('create',{},async(u,url,{method,body})=>{
        assert.equal(method,'POST');
        assert.equal(url,'https://sheets.googleapis.com/v4/spreadsheets');
        const [header,...rows]=body.sheets[0].data[0].rowData;
        assert.equal(header.values.length,5);
        assert.equal(new Set(rows.map(r=>r.values[0].userEnteredValue.stringValue)).size,19);
        assert.ok(rows.every(r=>r.values.length===3));
        return {spreadsheetId:'catalog1'};
    });
    assert.equal(result.id,'catalog1');
});
test('Catalog preserves zero stock and ignores missing or invalid prices',async()=>{
    const result=await run('catalog',{id:'catalog1'},async()=>({values:[['SKU','Produk','Ukuran','Harga IDR','Stok'],['sku','test','1kg',-1,0],['sku','test','2kg']]}));
    assert.deepEqual(result.rows.map(r=>r.slice(3)),[[null,0],[null,null]]);
    await assert.rejects(run('catalog',{id:'catalog1'},async()=>({values:[['invalid']]})));
});
test('Drive exports are plain text and bounded',async()=>{
    const result=await run('read',{id:'guide_1'},async(u,url,opts)=>{
        assert.equal(opts.plain,true);
        assert.equal(opts.query.mimeType,'text/plain');
        assert.equal(url,'https://www.googleapis.com/drive/v3/files/guide_1/export');
        return 'x'.repeat(50001);
    });
    assert.equal(result.text.length,50000);assert.equal(result.truncated,true);
});
test('Review replies need confirmation and cannot overwrite a changed review or existing reply',async()=>{
    const params={id:'rev',account:'accounts/1',location:'locations/2',updated:'t',text:'Thanks',confirm:true};
    let sent=0;
    const google=async(u,url,opts)=>{
        if(opts.method==='PUT'){
            assert.equal(url,'https://mybusiness.googleapis.com/v4/accounts/1/locations/2/reviews/rev/reply');
            sent++;
        }
        return {updateTime:'t'};
    };
    await assert.rejects(run('reply',{...params,confirm:false},google));
    await assert.rejects(run('reply',{...params,updated:'older'},google));
    await assert.rejects(run('reply',params,async()=>({updateTime:'t',reviewReply:{comment:'old'}})));
    assert.equal(sent,0);
    await run('reply',params,google);
    assert.equal(sent,1);
});
