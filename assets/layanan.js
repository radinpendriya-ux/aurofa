const get=id=>document.getElementById(id);
const plan=get('plan'), service=get('service');
function update(){
    get('request').href='/portal?produk='+service.value;
    const product=get(service.value);
    const summary=[product.querySelector('h3').textContent,product.querySelector('b').textContent,
        ...['goal','tools','time'].map(id=>get(id).value.trim() && get(id).parentElement.firstChild.textContent+' — '+get(id).value.trim())].filter(Boolean).join('\n');
    get('summary').textContent=summary;
    get('draft').href='mailto:admin@aurofa.com?subject='+encodeURIComponent('Permintaan '+service.selectedOptions[0].text)+'&body='+encodeURIComponent('Halo Aurora, saya ingin membahas layanan berikut.\n\n'+summary+'\n\nMohon konfirmasi jadwal dan biaya final.');
}
for(const product of document.querySelectorAll('.offers article,.session')){
    service.add(new Option(product.querySelector('h3').textContent,product.id));
    [...product.querySelectorAll('a')].pop().onclick=()=>{service.value=product.id;update();};
}
if([...service.options].some(o=>o.value===location.hash.slice(1)))service.value=location.hash.slice(1);
plan.oninput=update;
plan.onsubmit=event=>event.preventDefault();
get('print').onclick=()=>window.print();
plan.hidden=false;
update();

get('request').onclick=()=>{
    sessionStorage.setItem('orderDraft:'+service.value, get('summary').textContent);
};
