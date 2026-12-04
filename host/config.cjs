const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');

async function freePort() {
    return new Promise((resolve,reject) => {
        const s = net.createServer();
        s.once('error',reject); s.listen(0,'127.0.0.1',() => {
            const p = s.address().port; s.close(() => resolve(p));
        });
    });
}
async function save(root, config) {
    const file = path.join(root,'settings.json'), tmp = file+'.'+crypto.randomUUID();
    await fs.writeFile(tmp,JSON.stringify(config,null,4),{mode:0o600,flag:'wx'});
    await fs.rename(tmp,file);
}
async function load(root) {
    await fs.mkdir(root,{recursive:true,mode:0o700});
    try { return JSON.parse(await fs.readFile(path.join(root,'settings.json'),'utf8')); }
    catch(e) { if(e.code !== 'ENOENT') throw e; }
    const config = {mode:'local',port:8443,adminPort:await freePort(),domain:'',tag:null,
        adminToken:crypto.randomBytes(32).toString('hex'), startup:false, tunnelSecret:null};
    await save(root,config); return config;
}
function hostname(value) {
    if (typeof value !== 'string' || value.length > 253 || !/^(?=.+\.)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value) || value.split('.').some(s=>s.length>63) || net.isIP(value)) throw new Error('Enter a hostname, such as relay.example.com');
    return value.toLowerCase();
}
function validate(input, adminPort) {
    if (!['local','lan','tunnel','direct','advanced'].includes(input.mode)) throw new Error('Unknown hosting mode');
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === adminPort || (input.mode === 'direct' && [8080,8444].includes(port))) throw new Error('Choose an unused port between 1024 and 65535');
    return {mode:input.mode, port, domain:['tunnel','direct'].includes(input.mode)?hostname(input.domain):'', startup:input.startup===true};
}
function addresses() {
    return Object.values(os.networkInterfaces()).flat().filter(a=>a && !a.internal && a.family==='IPv4').map(a=>a.address);
}
function caddyfile(config) {
    return `{\n    admin off\n    http_port 8080\n    https_port 8444\n    auto_https disable_redirects\n}\n${hostname(config.domain)} {\n    reverse_proxy 127.0.0.1:${config.port}\n}\n`;
}
module.exports={load,save,freePort,validate,addresses,caddyfile};
