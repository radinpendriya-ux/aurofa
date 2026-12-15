// Opt in only after verifying the sender. Never include order briefs or account tokens.
export async function notify(event,email,id,request=fetch,env=process.env){
    if(env.AURORA_RESEND_ENABLED!=='1'||!env.RESEND_API_KEY) return 'disabled';
    const messages={
        welcome:'Selamat datang di Aurora. Ruang pelanggan Anda sudah tersedia.',
        new:'Pengajuan Anda sudah kami terima.',
        quote:'Penawaran Anda siap ditinjau. Periksa jadwal, lingkup dan harga di portal.',
        accept:'Penawaran telah disetujui. Tagihan tersedia di portal.',
        progress:'Ada perkembangan baru pada proyek Anda.',
        cancel:'Pengajuan Anda telah dibatalkan.',
        paid:'Pembayaran Anda telah kami terima melalui Midtrans. Kuitansi tersedia di portal.',
        admin:'Ada pembaruan pesanan pelanggan. Buka dashboard pemilik untuk meninjaunya.'
    };
    if(!Object.hasOwn(messages,event))return 'disabled';
    try{
        const res=await request('https://api.resend.com/emails',{
            method:'POST',redirect:'error',signal:AbortSignal.timeout(3500),
            headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':event+'-'+id},
            body:JSON.stringify({from:'Aurora <admin@aurofa.com>',to:[event==='admin'?'admin@aurofa.com':email],
                subject:event==='welcome'?'Selamat datang di Aurora':'Pembaruan pesanan Aurora',
                text:messages[event]+'\n\nhttps://www.aurofa.com/'+(event==='admin'?'admin':'portal')+'\n\nPT Aurora Teknologi Nusantara'})
        });
        if(res.ok)return 'accepted';
    }catch{}
    console.warn('Transactional email unavailable',event);
    return 'failed';
}
