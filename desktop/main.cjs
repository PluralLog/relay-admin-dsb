const {app,BrowserWindow,Tray,Menu,ipcMain,session,safeStorage,utilityProcess,shell,dialog,clipboard} = require('electron');
const path=require('node:path');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const settings=require('./host/config.cjs');
const releases=require('./host/releases.cjs');
const {Supervisor}=require('./host/supervisor.cjs');

var win, tray, dashboard, host, origin, quitting=false;
const smoke=process.argv.includes('--smoke-test');
// A smoke test must not touch an existing relay or its configuration.
if(smoke){
    const temp=require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(),'plurallog-smoke-'));
    app.setPath('userData',temp);
}
const header=crypto.randomBytes(32).toString('hex');
const resources=app.isPackaged?process.resourcesPath:path.join(__dirname,'resources');
const root=path.join(app.getPath('userData'),'relay');
const secrets={
    encrypt(value){
        if(!safeStorage.isEncryptionAvailable() || (process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text'))throw new Error('No secure credential store available. Set up your system keyring first.');
        return safeStorage.encryptString(value).toString('base64');
    },
    decrypt(value){return safeStorage.decryptString(Buffer.from(value,'base64'));}
};
function openWindow(){
    if(win&&!win.isDestroyed()){win.show();return;}
    win=new BrowserWindow({width:1180,height:820,minWidth:800,minHeight:620,show:false,webPreferences:{
        preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,
        partition:'relay-manager',devTools:!app.isPackaged
    }});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',(e,url)=>{if(new URL(url).origin!==origin)e.preventDefault();});
    win.webContents.on('will-attach-webview',e=>e.preventDefault());
    win.on('close',e=>{if(!quitting&&tray){e.preventDefault();win.hide();}});
    win.once('ready-to-show',()=>win.show());
    win.loadURL(origin+'/hosting').catch(e=>dialog.showErrorBox('Dashboard',e.message));
}
function handlers(){
    const calls={
        status:()=>host.status(), releases:()=>releases.releases(),
        configure:async input=>{if(!input||typeof input!=='object')throw new Error('Invalid settings');
            if(input.token && (typeof input.token!=='string'||input.token.length>8192))throw new Error('Invalid tunnel token');
            if(input.startup&&process.platform==='linux')throw new Error('Start on sign-in is not supported on Linux yet');
            const status=await host.configure(input);
            if(process.platform!=='linux')app.setLoginItemSettings({openAtLogin:status.startup});return status;},
        install:tag=>host.install(tag),start:()=>host.start(),stop:()=>host.stop(),test:()=>host.test(),
        backup:()=>host.task(()=>host.backup()),
        openData:()=>shell.openPath(root),
        cloudflare:()=>shell.openExternal('https://one.dash.cloudflare.com/'),
        copyAddress:()=>{const c=host.config;const address=['tunnel','direct'].includes(c.mode)?`https://${c.domain}`:c.mode==='lan'?`http://${settings.addresses()[0]||'127.0.0.1'}:${c.port}`:`http://127.0.0.1:${c.port}`;clipboard.writeText(address);}
    };
    for(const [name,fn] of Object.entries(calls))ipcMain.handle('host:'+name,async(event,arg)=>{
        if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||new URL(event.senderFrame.url).origin!==origin)throw new Error('Unauthorized request');
        return fn(arg);
    });
}
async function init(){
    const config=await settings.load(root);
    host=new Supervisor(root,resources,config,secrets);
    try{await host.bundled();}catch(e){host.error=e.message;}
    const port=await settings.freePort(); origin=`http://127.0.0.1:${port}`;
    const ses=session.fromPartition('relay-manager');
    ses.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
    ses.setPermissionCheckHandler(()=>false);
    // this secret never enters JS in the renderer. a regular browser on the same port is not an admin.
    ses.webRequest.onBeforeRequest((details,cb)=>{
        try{cb({cancel:new URL(details.url).origin!==origin});}catch{cb({cancel:true});}
    });
    ses.webRequest.onBeforeSendHeaders((details,cb)=>{
        const headers={...details.requestHeaders};
        if(new URL(details.url).origin===origin)headers['X-Relay-Desktop']=header;
        cb({requestHeaders:headers});
    });
    dashboard=utilityProcess.fork(path.join(resources,'dashboard','server.js'),[],{cwd:path.join(resources,'dashboard'),env:{...process.env,
        NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:String(port),PLURALLOG_DESKTOP_SECRET:header,
        ADMIN_TOKEN:config.adminToken,RELAY_URL:`http://127.0.0.1:${config.adminPort}`,JWT_SECRET:crypto.randomBytes(32).toString('hex')},stdio:'pipe'});
    dashboard.stdout?.on('data',()=>{});dashboard.stderr?.on('data',data=>host.log('dashboard',data));
    dashboard.on('exit',()=>{if(!quitting)dialog.showErrorBox('Dashboard stopped','Close and reopen the manager to restart its dashboard.');});
    let ready=false;
    for(let i=0;i<120;i++){
        try{const res=await fetch(origin+'/login',{signal:AbortSignal.timeout(1000),redirect:'manual'});if(res.status<500){ready=true;break;}}catch{}
        await new Promise(r=>setTimeout(r,250));
    }
    if(!ready)throw new Error('Dashboard did not start');
    handlers();
    if(smoke){
        const denied=await fetch(origin+'/api/health',{redirect:'manual'});
        if(denied.status!==401)throw new Error('Unauthenticated dashboard API was not denied');
        const allowed=await fetch(origin+'/hosting',{headers:{'X-Relay-Desktop':header},redirect:'manual'});
        if(!allowed.ok || !(await allowed.text()).includes('Hosting'))throw new Error('Desktop hosting page did not render');
        openWindow();
        await win.webContents.executeJavaScript('void 0').catch(()=>{});
        const until=Date.now()+20000;
        let loaded=false;
        while(Date.now()<until){
            try{loaded=await win.webContents.executeJavaScript('Boolean(window.plurallog && document.body.innerText.includes("Connectivity"))');if(loaded)break;}catch{}
            await new Promise(r=>setTimeout(r,200));
        }
        if(!loaded)throw new Error('Hosting UI or IPC did not load');
        if(host.config.tag){await host.start();await host.test();await host.stop();}
        console.log('Desktop integration smoke test passed');
        app.quit();return;
    }
    try{
        tray=new Tray(path.join(__dirname,'icon.png'));tray.setToolTip('PluralLog Relay Manager');
        tray.setContextMenu(Menu.buildFromTemplate([{label:'Open dashboard',click:openWindow},{label:'Stop relay',click:()=>host.stop().catch(e=>dialog.showErrorBox('Relay',e.message))},{label:'Exit and stop relay',click:()=>app.quit()}]));
        tray.on('click',openWindow);
    }catch{tray=null;}
    openWindow();
    if(config.startup&&host.config.tag)host.start().catch(()=>{});
}
if(!app.requestSingleInstanceLock())app.quit();
else{
    app.on('second-instance',()=>{if(origin)openWindow();});
    app.whenReady().then(init).catch(e=>{if(smoke){console.error(e);dashboard?.kill();app.exit(1);}else{dialog.showErrorBox('PluralLog Relay Manager',e.message);app.quit();}});
    app.on('activate',()=>{if(origin)openWindow();});
    app.on('window-all-closed',()=>{if(!tray)app.quit();});
    app.on('before-quit',e=>{
        if(quitting)return;
        e.preventDefault();
        if(host?.busy){dialog.showErrorBox('Operation in progress','Allow the current operation to finish before exiting.');return;}
        (async()=>{try{if(host)await host.stop();quitting=true;dashboard?.kill();app.quit();}catch(err){dialog.showErrorBox('Could not stop relay',err.message);}})();
    });
}
