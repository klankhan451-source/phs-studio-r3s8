/* Songlap Deals: real Telegram/Gmail Support logos. */
(function(){
var TG='<svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true" style="display:block"><circle cx="12" cy="12" r="12" fill="#fff"/><path fill="#229ED9" d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-.817 4.476-.722z"/></svg>';
var GM='<svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true" style="display:block"><rect x="1" y="4" width="22" height="16" rx="2.5" fill="#fff" stroke="#dadce0"/><path fill="#4285F4" d="M1 6.8 5.6 10.2V20H3.5A2.5 2.5 0 0 1 1 17.5z"/><path fill="#34A853" d="M23 6.8 18.4 10.2V20h2.1A2.5 2.5 0 0 0 23 17.5z"/><path fill="#FBBC04" d="M23 4h-4.6v6.2L23 6.8z"/><path fill="#EA4335" d="M5.6 4 12 8.9 18.4 4v6.2L12 15 5.6 10.2z"/><path fill="#C5221F" d="M1 4h4.6v6.2L1 6.8z"/></svg>';
function small(s){return s.replace('width="30" height="30"','width="22" height="22"');}
function cleanup(){
 document.querySelectorAll('.support').forEach(function(el){if(el.id!=='songlapSupport')el.style.display='none';});
 document.querySelectorAll('a[href*="t.me/"],a[href^="mailto:"]').forEach(function(a){
  if(a.closest('#songlapSupport'))return;
  var tg=a.href.indexOf('t.me')>-1;
  a.innerHTML=(tg?small(TG):small(GM))+'<span>'+(tg?'Telegram':'Gmail')+'</span>';
  a.style.cssText='display:inline-flex;align-items:center;gap:6px;vertical-align:middle;font-weight:800;text-decoration:none';
  a.setAttribute('aria-label',tg?'Telegram support':'Gmail support');
 });
 document.querySelectorAll('body > div,body > footer').forEach(function(el){
  if(el.id==='songlapSupport'||el.id==='lock'||el.querySelector('input'))return;
  if(getComputedStyle(el).position==='fixed'&&el.querySelector('a[href*="t.me/"]'))el.style.display='none';
 });
}
function run(){
 if(!document.getElementById('songlapSupportStyle')){var st=document.createElement('style');st.id='songlapSupportStyle';st.textContent='@media(max-width:640px){#songlapSupport{bottom:78px!important;right:12px!important}}@media print{#songlapSupport{display:none!important}}';document.head.appendChild(st);}
 if(!document.getElementById('songlapSupport')){
  var d=document.createElement('div');d.id='songlapSupport';d.setAttribute('role','contentinfo');d.setAttribute('aria-label','Support');
  d.style.cssText='position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;align-items:center;gap:10px;background:#fff;color:#211922;border:1px solid rgba(0,0,0,.08);border-radius:999px;padding:8px 14px 8px 18px;box-shadow:0 12px 32px rgba(0,0,0,.25);font:800 15px system-ui,Arial,sans-serif';
  d.innerHTML='Support <a href="https://t.me/+ZN7rZTqNhyA0ODk1" target="_blank" rel="noopener" aria-label="Telegram support" title="Telegram support" style="display:inline-flex;line-height:0">'+TG+'</a><a href="mailto:mdovkhan01@gmail.com" aria-label="Gmail support" title="Email support" style="display:inline-flex;line-height:0">'+GM+'</a>';
  document.body.appendChild(d);
 }
 cleanup();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run);else run();
setTimeout(run,700);setTimeout(run,1800);setTimeout(run,3500);
})();
