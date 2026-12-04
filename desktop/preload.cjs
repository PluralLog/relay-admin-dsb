const {contextBridge,ipcRenderer}=require('electron');
const call=(name,arg)=>ipcRenderer.invoke('host:'+name,arg);
contextBridge.exposeInMainWorld('plurallog',{
    status:()=>call('status'),releases:()=>call('releases'),configure:input=>call('configure',input),
    install:tag=>call('install',tag),start:()=>call('start'),stop:()=>call('stop'),test:()=>call('test'),
    backup:()=>call('backup'),openData:()=>call('openData'),cloudflare:()=>call('cloudflare'),copyAddress:()=>call('copyAddress')
});
