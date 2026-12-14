import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
test('public design stylesheets match their content fingerprint',()=>{
    const pages=readdirSync('.').filter(f=>f.endsWith('.html'));
    for(const page of pages){
        const html=readFileSync(page,'utf8');
        assert.doesNotMatch(html,/assets\/(home|studio)\.css/);
        for(const [,file,hash] of html.matchAll(/href="\/(assets\/(?:brand|aurora)-([0-9a-f]+)\.css)"/g)){
            assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex').slice(0,10),hash,page);
        }
    }
    for(const page of ['index','id','portofolio','portal','produk-aurora','admin']){
        assert.match(readFileSync(page+'.html','utf8'),/assets\/aurora-[0-9a-f]{10}\.css/);
    }
});
