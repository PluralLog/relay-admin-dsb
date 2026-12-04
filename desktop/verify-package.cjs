const fs = require('node:fs');
const path = require('node:path');
const {appFiles, resourceFiles} = require('./verify-stage.cjs');

// afterPack runs on the actual application, before the DMG/installer is made.
// Check the files that the Electron entry point needs, not just the staging tree.
module.exports = async function verifyPackage(context) {
    const {extractFile} = await import('@electron/asar');
    const resources = context.electronPlatformName === 'darwin'
        ? path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents', 'Resources')
        : path.join(context.appOutDir, 'resources');
    const archive = path.join(resources, 'app.asar');
    for (const name of appFiles) {
        const original = fs.readFileSync(path.join(__dirname, name));
        let packed;
        try { packed = extractFile(archive, name); }
        catch (e) { throw new Error(`Packaged application is missing ${name}: ${e.message}`); }
        if (!original.equals(packed)) throw new Error(`Packaged copy of ${name} differs from staging`);
    }
    for (const name of resourceFiles) {
        const file = path.join(resources, name);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile() || !fs.statSync(file).size)
            throw new Error(`Packaged application is missing resources/${name}`);
    }
    const assets = path.join(resources, 'dashboard/.next/static');
    if (!fs.existsSync(assets) || !fs.readdirSync(assets).length) throw new Error('Packaged dashboard is missing static assets');
    console.log('Verified packaged application and dashboard resources');
};
