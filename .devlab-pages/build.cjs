const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const [sourceArg, destinationArg] = process.argv.slice(2);
if (!sourceArg || !destinationArg) throw Error('Indica origen estático y carpeta nueva de salida.');
const source = path.resolve(sourceArg);
const destination = path.resolve(destinationArg);
const pwa = process.env.DEVLAB_PWA === 'true';
const reserved = /^devlab-(?:app\.webmanifest|sw\.js|install\.js|icon-(?:192|512)\.png)$/i;
const extensions = /\.(?:html|css|js|mjs|svg|png|jpe?g|gif|webp|avif|ico|woff2?|txt|json|webmanifest)$/i;
const secret = /BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[a-z0-9_]{25,}|github_pat_[a-z0-9_]{25,}|AKIA[A-Z0-9]{16}|sk-[a-z0-9_-]{25,}/i;
const files = new Map();
if (!fs.lstatSync(source).isDirectory() || fs.realpathSync(source) !== source || destination.startsWith(source + path.sep))
  throw Error('Usa un directorio estático real y una salida situada fuera de él.');

function collect(directory, prefix) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(entry.name) ||
      /secret|credential|password|auth.?token/i.test(entry.name) || reserved.test(entry.name)) {
      throw Error('Nombre no permitido en el sitio: ' + entry.name);
    }
    const absolute = path.join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory()) collect(absolute, relative + '/');
    else {
      if (!entry.isFile() || !extensions.test(entry.name)) throw Error('Recurso no estático o enlace: ' + relative);
      if (fs.statSync(absolute).size > 10 * 1024 * 1024 || files.size >= 400) throw Error('El sitio supera el límite de recursos.');
      const body = fs.readFileSync(absolute);
      if (/\.(html|css|m?js|json|svg|txt|webmanifest)$/i.test(entry.name) && secret.test(body.toString('utf8')))
        throw Error('Se detectó un patrón sensible en ' + relative);
      files.set(relative, body);
    }
  }
}
collect(source, '');
if (!files.has('index.html')) throw Error('Falta index.html.');

function png(size) {
  function number(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
  function chunk(name, data) {
    const payload = Buffer.concat([Buffer.from(name), data]);
    let crc = 0xffffffff;
    for (const v of payload) {
      crc ^= v;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return Buffer.concat([number(data.length), payload, number(crc ^ 0xffffffff)]);
  }
  const rows = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const distance = Math.abs(x - size / 2) + Math.abs(y - size / 2);
    const color = distance > size * 0.17 && distance < size * 0.32 ? [104, 217, 195] : [21, 38, 56];
    const i = y * (1 + size * 3) + 1 + x * 3;
    rows.set(color, i);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([number(size),number(size),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
function put(name, data) { files.set(name, Buffer.isBuffer(data) ? data : Buffer.from(data)); }
const cleanup = "const prefix='devlab-pages:'+self.registration.scope+':';";
if (pwa) {
  const index = files.get('index.html').toString('utf8');
  if (!/<\/head\s*>/i.test(index) || /rel\s*=\s*['"]manifest|serviceWorker\s*\./i.test(index))
    throw Error('La página necesita un head y un único sistema PWA.');
  put('index.html', index.replace(/<\/head\s*>/i,
    '<link rel="manifest" href="./devlab-app.webmanifest"><script src="./devlab-install.js" defer></script></head>'));
  const title = (/<title[^>]*>([^<]+)<\/title>/i.exec(index) || [null,'Aplicación web'])[1].trim().slice(0,60);
  put('devlab-app.webmanifest', JSON.stringify({id:'./',name:title,short_name:title.slice(0,20),
    start_url:'./',scope:'./',display:'standalone',background_color:'#152638',theme_color:'#152638',
    icons:[192,512].map(size=>({src:'./devlab-icon-'+size+'.png',sizes:size+'x'+size,type:'image/png'}))}));
  for (const size of [192,512]) put('devlab-icon-'+size+'.png',png(size));
  put('devlab-install.js', [
    'if ("serviceWorker" in navigator) {',
    '  let reload = false;',
    '  navigator.serviceWorker.addEventListener("controllerchange", () => { if(reload) location.reload(); });',
    '  navigator.serviceWorker.register("./devlab-sw.js",{updateViaCache:"none"}).then(reg => {',
    '    const notice = () => {',
    '      if (!reg.waiting || document.querySelector("[data-devlab-update]")) return;',
    '      const button = document.createElement("button"); button.dataset.devlabUpdate = "";',
    '      button.textContent = "Actualizar aplicación";',
    '      button.onclick = () => { reload=true; reg.waiting.postMessage("activate"); };',
    '      document.body.appendChild(button);',
    '    };',
    '    notice(); reg.addEventListener("updatefound", () => { if(reg.installing) reg.installing.addEventListener("statechange",notice); });',
    '  }).catch(error => console.warn("Modo offline no disponible",error));',
    '}'
  ].join('\n'));
  const hash = crypto.createHash('sha256');
  for (const [name, body] of [...files].sort(([a],[b]) => a.localeCompare(b))) hash.update(name).update(body);
  const assets = JSON.stringify(['./', ...[...files.keys()].map(name => './'+name)]);
  put('devlab-sw.js', [
    cleanup, 'const cache=prefix+'+JSON.stringify(hash.digest('hex'))+';',
    'const assets=new Set('+assets+'.map(name=>new URL(name,self.registration.scope).href));',
    'self.addEventListener("install", e=>e.waitUntil(caches.open(cache).then(c=>c.addAll([...assets].map(url=>new Request(url,{cache:"reload"}))))));',
    'self.addEventListener("message",e=>{if(e.data==="activate")self.skipWaiting();});',
    'self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(prefix)&&k!==cache).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));',
    'self.addEventListener("fetch",e=>{if(e.request.method!=="GET"||!assets.has(e.request.url)) return;',
    'e.respondWith(caches.open(cache).then(async c=>(await c.match(e.request))||fetch(e.request)));});'
  ].join('\n'));
} else {
  put('devlab-sw.js', cleanup +
    'self.addEventListener("install",()=>self.skipWaiting());' +
    'self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith(prefix)).map(x=>caches.delete(x)))).then(()=>self.registration.unregister())));');
}
fs.mkdirSync(destination);
for (const [file, body] of files) {
  const target = path.join(destination, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body, { flag:'wx' });
}
console.log('Preparados ' + files.size + ' recursos estáticos; PWA: ' + pwa);
