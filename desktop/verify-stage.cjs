const fs = require('node:fs');
const path = require('node:path');

const appFiles = ['main.cjs', 'preload.cjs', 'icon.png', 'host/config.cjs', 'host/releases.cjs', 'host/supervisor.cjs'];
const resourceFiles = ['dashboard/server.js', 'dashboard/.next/BUILD_ID', 'dashboard/node_modules/next/package.json'];

function verifyStage(root) {
    for (const name of appFiles.concat(resourceFiles.map(name => 'resources/' + name))) {
        const file = path.join(root, name);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile() || !fs.statSync(file).size)
            throw new Error(`Desktop build is missing ${name}. Run npm run build:desktop from the repository root.`);
    }
    const assets = path.join(root, 'resources/dashboard/.next/static');
    if (!fs.existsSync(assets) || !fs.statSync(assets).isDirectory() || !fs.readdirSync(assets).length)
        throw new Error('Desktop build is missing Next.js static assets. Run npm run build:desktop.');
    // The host code is shared with the standalone repo; don't package an old copy.
    for (const name of appFiles.filter(name => name.startsWith('host/'))) {
        const source = path.join(root, '..', name);
        if (!fs.readFileSync(source).equals(fs.readFileSync(path.join(root, name))))
            throw new Error(`Desktop copy of ${name} is stale. Run npm run build:desktop.`);
    }
}
module.exports = {appFiles, resourceFiles, verifyStage};
if (require.main === module) {
    try { verifyStage(__dirname); }
    catch (e) { console.error(e.message); process.exitCode = 1; }
}
