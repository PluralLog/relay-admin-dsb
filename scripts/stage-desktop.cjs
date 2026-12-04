const fs=require('node:fs/promises');
const path=require('node:path');
const release=require('../host/releases.cjs');
const root=path.resolve(__dirname,'..');
const desktop=path.join(root,'desktop'),resources=path.join(desktop,'resources');
async function main(){
    const dashboard=path.join(resources,'dashboard');
    await fs.rm(dashboard,{recursive:true,force:true});
    await fs.mkdir(resources,{recursive:true});
    await fs.cp(path.join(root,'.next','standalone'),dashboard,{recursive:true});
    await fs.cp(path.join(root,'.next','static'),path.join(dashboard,'.next','static'),{recursive:true});
    try{await fs.cp(path.join(root,'public'),path.join(dashboard,'public'),{recursive:true});}catch(e){if(e.code!=='ENOENT')throw e;}
    await fs.rm(path.join(desktop,'host'),{recursive:true,force:true});
    await fs.cp(path.join(root,'host'),path.join(desktop,'host'),{recursive:true});
    require('../desktop/verify-stage.cjs').verifyStage(desktop);
    const tag=process.env.RELAY_TAG;
    await fs.rm(path.join(resources,'native'),{recursive:true,force:true});
    if(tag){
        const dir=path.join(resources,'native');await fs.mkdir(dir,{recursive:true});
        const file=await release.install(tag,path.join(resources,'native-download'));
        await fs.copyFile(file,path.join(dir,release.assetName));await fs.chmod(path.join(dir,release.assetName),0o700);
        await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify({tag,name:release.assetName,sha256:await release.digestFile(file)},null,4));
        await fs.rm(path.join(resources,'native-download'),{recursive:true,force:true});
    }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
