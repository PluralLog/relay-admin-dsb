const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const cfg=require('../host/config.cjs');
const r=require('../host/releases.cjs');
const {Supervisor}=require('../host/supervisor.cjs');
test('only relay tags, numeric version ordering',()=>{
    assert(!r.tagRE.test('system-v2.1.0'));assert(!r.tagRE.test('relay-v1.2.3-beta'));
    assert(r.compareTags('relay-v2.10.0','relay-v2.9.9')>0);
    assert.equal(r.compareTags('relay-v2.1.0','relay-v2.1.0'),0);
    assert(!r.nativeRelease({tag_name:'relay-v2.1.0',assets:[{name:'source.zip'}]}));
    assert(r.nativeRelease({tag_name:'relay-v2.1.0',assets:[{name:r.assetName},{name:'SHA256SUMS-native.txt'}]}));
});
test('checksums bind to an exact file and reject duplicates',()=>{
    const digest='a'.repeat(64),line=`${digest}  ${r.assetName}`;
    assert.equal(r.checksum(line,r.assetName),digest);
    assert.throws(()=>r.checksum(line+'\n'+line,r.assetName));assert.throws(()=>r.checksum(line,'other'));
});
test('host settings cannot inject Caddy config or use reserved ports',()=>{
    const c=cfg.validate({mode:'direct',port:8443,domain:'relay.Example.com',startup:true},12345);
    assert.equal(c.domain,'relay.example.com');assert.match(cfg.caddyfile(c),/reverse_proxy 127\.0\.0\.1:8443/);
    for(const domain of ['relay.example.com\nfoo','https://relay.example.com','127.0.0.1','a..b'])assert.throws(()=>cfg.validate({mode:'direct',port:8443,domain},12345));
    for(const port of [0,65536,12345,8444,8080,1.2])assert.throws(()=>cfg.validate({mode:'direct',port,domain:'a.b'},12345));
});
test('storage persists, backup is a cold copy; token does not enter status',async()=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-test-'));
    try{
        const c=await cfg.load(root);assert.equal((await cfg.load(root)).adminToken,c.adminToken);
        const host=new Supervisor(root,root,c,{encrypt:v=>'encrypted-'+v});
        await host.configure({mode:'tunnel',port:8443,domain:'relay.example.com',token:'test-token'});
        assert(!JSON.stringify(host.status()).includes('test-token'));assert(!JSON.stringify(host.status()).includes(c.adminToken));
        await fs.mkdir(path.join(root,'data'));await fs.writeFile(path.join(root,'data','relay.db'),'db');
        const b=await host.backup();assert.equal(await fs.readFile(path.join(b,'data','relay.db'),'utf8'),'db');
        host.children.relay={};await assert.rejects(host.backup());delete host.children.relay;
        host.config.tag='relay-v2.1.1';await assert.rejects(host.install('relay-v2.1.0'),/Downgrade/);
    }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('supervisor starts and stops a child with separate health endpoints', {skip:process.platform==='win32'}, async()=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'relay-process-'));
    let host;
    try{
        const c=await cfg.load(root);c.port=await cfg.freePort();while(c.port===c.adminPort)c.port=await cfg.freePort();c.tag='relay-v9.0.0';
        host=new Supervisor(root,root,c,{});
        const exe=path.join(root,'releases',c.tag,r.assetName);await fs.mkdir(path.dirname(exe),{recursive:true});
        // an independent child is sufficient here to exercise pipes, readiness and stopping.
        await fs.writeFile(exe,`#!${process.execPath}\nconst http=require('node:http');\nconst servers=[process.env.PLURALLOG_PORT,process.env.PLURALLOG_MANAGED_ADMIN_PORT].map(p=>http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({version:'9.0.0',status:'ok'}));}).listen(Number(p),'127.0.0.1'));\nprocess.stdin.on('data',()=>{for(const s of servers)s.close();process.exit(0);});\n`,{mode:0o700});
        await host.start();assert.equal(host.status().running,true);assert.equal((await host.test()).ok,true);
        await host.stop();assert.equal(host.status().running,false);assert.deepEqual(host.status().services,[]);
    }finally{if(host)await host.stopChildren();await fs.rm(root,{recursive:true,force:true});}
});
