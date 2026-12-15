import {plans} from './catalog.js?v=4';
for(const [key,[title,description]] of Object.entries(plans)){
    const a=document.createElement('a');
    a.href='/portal?produk='+key;
    a.className='row';
    const icon=document.createElement('span'),name=document.createElement('h3'),info=document.createElement('p');
    icon.textContent='↗';
    name.textContent=title;
    info.textContent=description;
    a.append(icon,name,info);
    document.querySelector('#plans').append(a);
}
