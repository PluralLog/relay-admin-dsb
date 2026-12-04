const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const release = require('./releases.cjs');
const settings = require('./config.cjs');
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const deadline = ms => new Promise(r=>setTimeout(r,ms).unref());

async function health(port, adminToken) {
    const endpoint = adminToken ? '/api/v1/admin/stats' : '/api/v1/health';
    const res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {signal:AbortSignal.timeout(1500),headers:adminToken?{'X-Admin-Token':adminToken}:{}});
    if(!res.ok) throw new Error(`Health check returned ${res.status}`);
    return res.json();
}
class Supervisor {
    constructor(root, resources, config, secrets) {
        this.root=root; this.resources=resources; this.config=config; this.secrets=secrets;
        this.children={}; this.logs=[]; this.busy=false; this.running=false; this.error=''; this.started=null;
    }
    log(name,line) {
        // no request logs or token output from the tunnel; keep a bounded in-memory log.
        const msg = String(line).replaceAll(this.config.adminToken,'[redacted]').replace(/eyJ[A-Za-z0-9_+/=.-]{20,}/g,'[redacted]');
        this.logs.push(`${new Date().toISOString()} ${name}: ${msg.slice(0,1500)}`);
        if(this.logs.length>200) this.logs.shift();
    }
    async task(fn) {
        if(this.busy) throw new Error('Another operation is running');
        this.busy=true; this.error='';
        try {return await fn();} catch(e) {this.error=e.message; throw e;} finally {this.busy=false;}
    }
    status() {
        const c=this.config;
        return {mode:c.mode,port:c.port,domain:c.domain,tag:c.tag,startup:c.startup,hasToken:!!c.tunnelSecret,
            running:this.running,started:this.started,busy:this.busy,error:this.error,logs:this.logs.slice(-100),addresses:settings.addresses(),
            origin:`http://127.0.0.1:${c.port}`,path:this.root,services:Object.keys(this.children)};
    }
    async configure(input) { return this.task(async()=>{
        if(this.running || Object.keys(this.children).length) throw new Error('Stop the relay before changing connectivity');
        const next={...this.config,...settings.validate(input,this.config.adminPort)};
        if(input.token) next.tunnelSecret=this.secrets.encrypt(input.token.trim());
        if(next.mode==='tunnel'&&!next.tunnelSecret) throw new Error('Enter the Cloudflare tunnel token');
        await settings.save(this.root,next); this.config=next; return this.status();
    }); }
    async install(tag) {return this.task(async()=>{
        if(this.running||Object.keys(this.children).length) throw new Error('Stop the relay before installing');
        if(!release.tagRE.test(tag))throw new Error('Invalid relay tag');
        if(this.config.tag===tag) return this.status();
        if(this.config.tag && release.compareTags(tag,this.config.tag)<0)throw new Error('Downgrades require a compatible backup. Restore manually before using an older release.');
        await release.install(tag,path.join(this.root,'releases'));
        // changing the executable may change the db format, so take a cold copy first.
        if(this.config.tag) await this.backup();
        const next={...this.config,tag}; await settings.save(this.root,next); this.config=next;
        return this.status();
    });}
    async bundled() {
        if(this.config.tag) return;
        const dir=path.join(this.resources,'native');
        let manifest;
        try {manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'));} catch(e){if(e.code==='ENOENT')return;throw e;}
        if(!release.tagRE.test(manifest.tag)||manifest.name!==release.assetName) throw new Error('Invalid bundled relay manifest');
        const source=path.join(dir,release.assetName);
        if(await release.digestFile(source)!==manifest.sha256) throw new Error('Bundled relay checksum mismatch');
        const target=path.join(this.root,'releases',manifest.tag,release.assetName);
        await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
        await fs.copyFile(source,target); await fs.chmod(target,0o700);
        const next={...this.config,tag:manifest.tag}; await settings.save(this.root,next); this.config=next;
    }
    async backup() {
        if(Object.keys(this.children).length) throw new Error('Stop the relay before backing up');
        const data=path.join(this.root,'data');
        try {await fs.access(data);} catch(e){if(e.code==='ENOENT')return null;throw e;}
        const dest=path.join(this.root,'backups',new Date().toISOString().replace(/[:.]/g,'-'));
        await fs.mkdir(dest,{recursive:true,mode:0o700});
        await fs.cp(data,path.join(dest,'data'),{recursive:true,errorOnExist:true,force:false});
        await fs.writeFile(path.join(dest,'version.json'),JSON.stringify({tag:this.config.tag}),{mode:0o600});
        this.log('backup',dest); return dest;
    }
    launch(name,exe,args,env,quiet=false) {
        const p=spawn(exe,args,{cwd:this.root,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
        this.children[name]=p;
        p.stdin.on('error',()=>{});
        for(const s of [p.stdout,p.stderr]) s.on('data',chunk=>{if(!quiet)this.log(name,chunk);});
        p.on('error',e=>{this.log(name,e.message);this.error=`${name}: ${e.message}`;if(this.children[name]===p)delete this.children[name];});
        p.on('exit',(code,signal)=>{
            if(this.children[name]===p)delete this.children[name];
            this.log(name,`exited (${code ?? signal})`);
            if(this.running){this.error=`${name} stopped unexpectedly`;this.running=false;this.stopChildren().catch(e=>this.log('host',e.message));}
        });
        return p;
    }
    async start() {return this.task(async()=>{
        if(this.running)return this.status();
        if(Object.keys(this.children).length)throw new Error('Wait for previous services to stop');
        const c=this.config;
        if(!c.tag)throw new Error('Install a relay release first');
        const exe=path.join(this.root,'releases',c.tag,release.assetName);
        await fs.access(exe); await fs.mkdir(path.join(this.root,'data','volumes'),{recursive:true,mode:0o700});
        const env={...process.env}; for(const k of Object.keys(env))if(k.startsWith('PLURALLOG_'))delete env[k];
        // only these variables go into the managed relay. the user's shell shouldn't change its storage backend.
        Object.assign(env,{PLURALLOG_HOST:c.mode==='lan'?'0.0.0.0':'127.0.0.1',PLURALLOG_PORT:String(c.port),
            PLURALLOG_MANAGED_ADMIN_PORT:String(c.adminPort),PLURALLOG_ADMIN_TOKEN:c.adminToken,
            PLURALLOG_MANAGED_TRUST_PROXY:['direct','tunnel'].includes(c.mode)?'1':'0',
            PLURALLOG_DB_PATH:path.join(this.root,'data','relay.db'),PLURALLOG_VOLUME_PATH:path.join(this.root,'data','volumes'),
            PLURALLOG_DATABASE_BACKEND:'sqlite',PLURALLOG_VOLUME_BACKEND:'filesystem'});
        try {
            const p=this.launch('relay',exe,[],env);
            const deadline=Date.now()+90000;
            var ready=false;
            while(Date.now()<deadline && this.children.relay===p){
                try{const h=await health(c.port);await health(c.adminPort,c.adminToken);if(h.version!==c.tag.slice(7))throw new Error('Unexpected relay version');ready=true;break;}catch{await sleep(500);}
            }
            if(!ready)throw new Error('Relay did not start. Check the logs and selected port.');
            const suffix=process.platform==='win32'?'.exe':'';
            if(c.mode==='tunnel'){
                const tool=path.join(this.resources,'tools','cloudflared'+suffix); await fs.access(tool).catch(()=>{throw new Error('cloudflared is missing from this manager build');});
                this.launch('cloudflared',tool,['tunnel','--no-autoupdate','run'],{...process.env,TUNNEL_TOKEN:this.secrets.decrypt(c.tunnelSecret)},true);
            }
            if(c.mode==='direct'){
                const tool=path.join(this.resources,'tools','caddy'+suffix); await fs.access(tool).catch(()=>{throw new Error('Caddy is missing from this manager build');});
                const file=path.join(this.root,'Caddyfile'); await fs.writeFile(file,settings.caddyfile(c),{mode:0o600});
                this.launch('caddy',tool,['run','--config',file,'--adapter','caddyfile'],{...process.env,XDG_DATA_HOME:path.join(this.root,'caddy-data'),XDG_CONFIG_HOME:path.join(this.root,'caddy-config')});
            }
            await sleep(700);
            if(!this.children.relay||(c.mode==='tunnel'&&!this.children.cloudflared)||(c.mode==='direct'&&!this.children.caddy))throw new Error('A service exited during startup');
            this.running=true;this.started=new Date().toISOString();return this.status();
        }catch(e){await this.stopChildren();throw e;}
    });}
    async stopChildren() {
        this.running=false;this.started=null;
        for(const name of ['cloudflared','caddy','relay']){
            const p=this.children[name];if(!p)continue;
            const done=once(p,'exit').catch(()=>{});
            if(name==='relay'){p.stdin.end('stop\n');}else p.kill();
            await Promise.race([done,deadline(name==='relay'?35000:5000)]);
            if(this.children[name]===p){p.kill('SIGKILL');await Promise.race([done,deadline(5000)]);}
            if(this.children[name]===p)throw new Error(`Could not stop ${name}; backup/update disabled`);
        }
    }
    async stop(){return this.task(async()=>{await this.stopChildren();return this.status();});}
    async test(){return this.task(async()=>{
        await health(this.config.port); await health(this.config.adminPort,this.config.adminToken);
        if(['direct','tunnel'].includes(this.config.mode)){
            const url=`https://${this.config.domain}/api/v1/health`;
            const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10000)});
            if(!res.ok)throw new Error(`Public endpoint returned ${res.status}`);
            const body=await res.json(); const local=await health(this.config.port);
            if(body.version!==local.version||body.status!=='ok')throw new Error('Public endpoint does not match the local relay version');
            const denied=await fetch(`https://${this.config.domain}/api/v1/admin/stats`,{redirect:'error',signal:AbortSignal.timeout(10000)});
            if(denied.status!==404)throw new Error('Administrative route not blocked at the public endpoint');
            return {ok:true,detail:`HTTPS health check passed (${body.version}). Administrative route blocked. Verify from a separate network too; this test originates on the host.`,local};
        }
        return {ok:true,detail:'Local public and administrative listeners responded. LAN clients need a separate device test.'};
    });}
}
module.exports={Supervisor,health};
