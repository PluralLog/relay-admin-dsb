const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');
const { createWriteStream } = require('node:fs');

const repo = 'PluralLog/Binaries';
const assetName = `plurallog-relay-${process.platform}-${process.arch}${process.platform === 'win32' ? '.exe' : ''}`;
const tagRE = /^relay-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function compareTags(a, b) {
    const av = a.match(tagRE).slice(1).map(BigInt), bv = b.match(tagRE).slice(1).map(BigInt);
    for (let i = 0; i < 3; i++) if (av[i] !== bv[i]) return av[i] > bv[i] ? 1 : -1;
    return 0;
}
async function get(url, options = {}) {
    const res = await fetch(url, { ...options, signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`Download failed (${res.status}). Check GitHub access and try again.`);
    return res;
}
async function github(route) {
    return (await get(`https://api.github.com/repos/${repo}/${route}`, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
    })).json();
}
function nativeRelease(r) {
    return tagRE.test(r.tag_name) && !r.draft && !r.prerelease &&
        r.assets.some(a => a.name === assetName) && r.assets.some(a => a.name === 'SHA256SUMS-native.txt');
}
async function releases() {
    var found = [];
    for (let page = 1; page <= 20; page++) {
        const batch = await github(`releases?per_page=100&page=${page}`);
        found.push(...batch.filter(nativeRelease));
        if (batch.length < 100) break;
    }
    return found.sort((a,b) => compareTags(b.tag_name,a.tag_name)).map(r => ({tag:r.tag_name, date:r.published_at}));
}
function checksum(text, name) {
    const matches = text.split(/\r?\n/).map(line => line.match(/^([a-fA-F0-9]{64}) [ *](.+)$/)).filter(m => m && m[2] === name);
    if (matches.length !== 1) throw new Error(`Missing or ambiguous checksum for ${name}`);
    return matches[0][1].toLowerCase();
}
async function digestFile(file) {
    const hash = crypto.createHash('sha256');
    const stream = require('node:fs').createReadStream(file);
    for await (const chunk of stream) hash.update(chunk);
    return hash.digest('hex');
}
async function downloadAsset(asset, file, expected) {
    if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Invalid checksum');
    const url = new URL(asset.browser_download_url);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') throw new Error('Invalid asset URL');
    if (asset.digest && asset.digest !== `sha256:${expected}`) throw new Error('GitHub digest and release checksum disagree');
    const res = await get(url.href);
    const hash = crypto.createHash('sha256');
    var bytes = 0;
    try {
        await pipeline(Readable.fromWeb(res.body), new Transform({transform(chunk, enc, cb) {
            bytes += chunk.length;
            if (bytes > 350 * 1024 * 1024) return cb(new Error('Asset exceeds size limit'));
            hash.update(chunk); cb(null,chunk);
        }}), createWriteStream(file, {flags:'wx',mode:0o700}));
        if (hash.digest('hex') !== expected || (asset.size != null && bytes !== asset.size)) throw new Error('Asset verification failed');
        await fs.chmod(file, 0o700);
    } catch (e) { await fs.rm(file,{force:true}); throw e; }
}
async function install(tag, root) {
    if (!tagRE.test(tag)) throw new Error('Invalid relay tag');
    const r = await github(`releases/tags/${tag}`);
    if (!nativeRelease(r) || r.tag_name !== tag) throw new Error('This release has no compatible native executable');
    const asset = r.assets.find(a => a.name === assetName);
    const sums = r.assets.find(a => a.name === 'SHA256SUMS-native.txt');
    if (sums.size > 65536) throw new Error('Invalid checksum attachment');
    const expected = checksum(await (await get(sums.browser_download_url)).text(), assetName);
    const dir = path.join(root,tag), file = path.join(dir,assetName);
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    try {
        if (await digestFile(file) === expected) return file;
        throw new Error('Installed release differs from published checksum; remove the release directory manually');
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const temp = file + '.' + crypto.randomUUID() + '.part';
    await downloadAsset(asset,temp,expected);
    await fs.rename(temp,file);
    return file;
}
module.exports = {assetName, tagRE, compareTags, checksum, nativeRelease, digestFile, releases, install, downloadAsset};
