const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {appFiles, resourceFiles, verifyStage} = require('../desktop/verify-stage.cjs');

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-stage-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const desktop = path.join(root, 'desktop');
    function write(base, name, value = 'fixture') {
        const file = path.join(base, name);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, value);
    }
    for (const name of appFiles) {
        write(desktop, name);
        if (name.startsWith('host/')) write(root, name);
    }
    for (const name of resourceFiles) write(desktop, 'resources/' + name);
    write(desktop, 'resources/dashboard/.next/static/chunks/test.js');
    return {desktop, root, write};
}

test('desktop staging rejects a missing host module before packaging', t => {
    const {desktop} = fixture(t);
    assert.doesNotThrow(() => verifyStage(desktop));
    fs.rmSync(path.join(desktop, 'host/config.cjs'));
    assert.throws(() => verifyStage(desktop), /missing host\/config.cjs/);
});

test('desktop staging rejects stale host modules and missing dashboard resources', t => {
    const {desktop, root, write} = fixture(t);
    write(root, 'host/config.cjs', 'new source');
    assert.throws(() => verifyStage(desktop), /host\/config.cjs is stale/);
    write(desktop, 'host/config.cjs', 'new source');
    assert.doesNotThrow(() => verifyStage(desktop));
    fs.rmSync(path.join(desktop, 'resources/dashboard/server.js'));
    assert.throws(() => verifyStage(desktop), /missing resources\/dashboard\/server.js/);
});

test('distribution invokes staging and verifies the packaged application', () => {
    const root = require('../package.json');
    const desktop = require('../desktop/package.json');
    assert.match(root.scripts['dist:desktop'], /^npm run build:desktop && /);
    assert.match(desktop.scripts.dist, /^node verify-stage.cjs && /);
    assert.equal(desktop.build.afterPack, './verify-package.cjs');
    assert(desktop.build.files.includes('host/**/*'));
});
