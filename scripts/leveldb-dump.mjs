// LevelDB(.ldb/.log) 只读解析：抽出指定 localStorage key 的所有历史版本
// node scripts/leveldb-dump.mjs "<leveldb目录>" my_wz_scores
import fs from 'node:fs';
import path from 'node:path';

// ---------- snappy raw block 解压 ----------
function snappyUncompress(input) {
    let ip = 0;
    let len = 0, shift = 0;
    while (true) {
        const b = input[ip++];
        len |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
        if (shift > 35) throw new Error('bad snappy length');
    }
    const out = Buffer.alloc(len);
    let op = 0;
    while (ip < input.length) {
        const tag = input[ip++];
        const t = tag & 0x03;
        if (t === 0) {
            let l = tag >> 2;
            if (l < 60) {
                l += 1;
            } else {
                const n = l - 59;
                l = 0;
                for (let i = 0; i < n; i++) l += input[ip++] << (8 * i);
                l += 1;
            }
            input.copy(out, op, ip, ip + l);
            ip += l; op += l;
        } else {
            let l, off;
            if (t === 1) {
                l = ((tag >> 2) & 0x07) + 4;
                off = ((tag >> 5) << 8) | input[ip++];
            } else if (t === 2) {
                l = (tag >> 2) + 1;
                off = input[ip] | (input[ip + 1] << 8); ip += 2;
            } else {
                l = (tag >> 2) + 1;
                off = input.readUInt32LE(ip); ip += 4;
            }
            for (let i = 0; i < l; i++) { out[op] = out[op - off]; op++; }
        }
    }
    return out;
}

function readVarint(buf, pos) {
    let val = 0, shift = 0, p = pos;
    while (true) {
        const b = buf[p++];
        val |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
    }
    return [val, p];
}

function readBlock(buf, offset, size) {
    if (offset + size + 5 > buf.length) return null;
    // BlockHandle.size 不含 5 字节 trailer（1B 压缩类型 + 4B crc32c），trailer 紧跟块数据
    const body = buf.subarray(offset, offset + size);
    const type = buf[offset + size];
    try {
        if (type === 0) return body;
        if (type === 1) return snappyUncompress(body);
    } catch { return null; }
    return null;
}

// block 内条目：shared/non_shared/value_len varint 前缀压缩
function* entries(block) {
    let i = 0, prev = Buffer.alloc(0);
    while (i < block.length) {
        let shared, nonShared, vlen;
        try {
            [shared, i] = readVarint(block, i);
            [nonShared, i] = readVarint(block, i);
            [vlen, i] = readVarint(block, i);
        } catch { return; }
        if (i + nonShared + vlen > block.length) return;
        const key = Buffer.concat([prev.subarray(0, shared), block.subarray(i, i + nonShared)]);
        const value = block.subarray(i + nonShared, i + nonShared + vlen);
        prev = key;
        i += nonShared + vlen;
        yield [key, value];
    }
}

function parseTable(buf, sink) {
    if (buf.length < 48) return false;
    const footer = buf.subarray(buf.length - 48);
    // leveldb table magic 0xdb4775248b80fb57，小端落在末尾 8 字节
    if (footer.readUInt32LE(40) !== 0x8b80fb57 || footer.readUInt32LE(44) !== 0xdb477524) {
        return false;
    }
    let [metaOff, p] = readVarint(footer, 0);
    let [metaSize] = [0, 0];
    [metaSize, p] = readVarint(footer, p);
    let [idxOff, q] = readVarint(footer, p);
    let idxSize;
    [idxSize, q] = readVarint(footer, q);
    const index = readBlock(buf, idxOff, idxSize);
    if (!index) return false;
    for (const [, handle] of entries(index)) {
        const [off, p2] = readVarint(handle, 0);
        const [size] = readVarint(handle, p2);
        const data = readBlock(buf, off, size);
        if (!data) continue;
        for (const [k, v] of entries(data)) sink(k, v);
    }
    return true;
}

function decodeValue(v) {
    if (!v || v.length < 2) return String(v || '');
    const marker = v[0];
    const body = v.subarray(1);
    // Chromium localStorage 序列化：首字节 0 = UTF-16LE，1 = 8bit(Latin-1/UTF-8)
    if (marker === 0) return body.toString('utf16le');
    if (marker === 1) return body.toString('utf8');
    return v.toString('utf8');
}

const dir = process.argv[2];
const key = process.argv[3] || 'my_wz_scores';
if (!dir) { console.log('用法: node scripts/leveldb-dump.mjs "<leveldb目录>" [key]'); process.exit(1); }

const files = fs.readdirSync(dir).filter(f => /\.(ldb|log)$/i.test(f));
const found = [];
for (const f of files) {
    const buf = fs.readFileSync(path.join(dir, f));
    if (!buf.includes(Buffer.from(key))) continue;
    const sink = (k, v) => {
        if (!k.includes(Buffer.from(key))) return;
        const text = decodeValue(v);
        found.push({ file: f, key: k.toString('utf8').replace(/\u0000/g, '|'), text });
    };
    const ok = /\.ldb$/i.test(f) ? parseTable(buf, sink) : false;
    if (!ok) {
        // .log 或解析失败：明文扫描
        const idx = buf.indexOf(Buffer.from(key));
        if (idx >= 0) {
            const seg = buf.subarray(idx, idx + 800000);
            const t1 = seg.toString('utf16le');
            for (const pat of ['[{"week"', '[{ "week"']) {
                let k0 = t1.indexOf(pat);
                if (k0 >= 0) sink(Buffer.from(key), Buffer.concat([Buffer.from([1]), Buffer.from(t1.slice(k0), 'utf16le')]));
            }
            const t2 = seg.toString('utf8');
            const k0 = t2.indexOf('[{"week"');
            if (k0 >= 0) sink(Buffer.from(key), Buffer.concat([Buffer.from([0]), Buffer.from(t2.slice(k0), 'utf8')]));
        }
    }
}

console.log(`扫描 ${files.length} 个文件，命中 ${found.length} 条含 ${key} 的记录`);
const parsed = [];
for (const f of found) {
    const m = f.text.match(/\[\s*\{\s*"week"[\s\S]*$/);
    if (!m) { console.log(`  [${f.file}] 命中但未定位 JSON 起点: ${JSON.stringify(f.text.slice(0, 120))}`); continue; }
    // 括号配平取完整数组
    const s = f.text.slice(f.text.indexOf('[{'));
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') inStr = true;
        else if (c === '[' || c === '{') depth++;
        else if (c === ']' || c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) { console.log(`  [${f.file}] JSON 不完整（被分块截断）`); continue; }
    try {
        const arr = JSON.parse(s.slice(0, end));
        if (Array.isArray(arr) && arr.length && arr[0].week !== undefined) parsed.push({ ...f, arr });
    } catch (e) { console.log(`  [${f.file}] JSON 解析失败: ${e.message}`); }
}

const uniq = new Map();
for (const p of parsed) {
    const weeks = [...new Set(p.arr.map(x => String(x.week)))].sort((a, b) => Number(a) - Number(b));
    const sig = weeks.join(',');
    const prev = uniq.get(sig);
    if (!prev || p.arr.length >= prev.arr.length) uniq.set(sig, { ...p, weeks });
}
console.log(`\n可用版本 ${uniq.size} 个:`);
for (const v of [...uniq.values()].sort((a, b) => b.weeks.length - a.weeks.length)) {
    console.log(`  ${v.file} 周数=${v.weeks.length} 周=${v.weeks.join(',')}`);
}
const best = [...uniq.values()].sort((a, b) => b.weeks.length - a.weeks.length)[0];
if (best) {
    fs.mkdirSync('data', { recursive: true });
    const out = `data/recovered-wz-scores.json`;
    fs.writeFileSync(out, JSON.stringify(best.arr, null, 2));
    console.log(`\n导出 ${best.weeks.length} 周 -> ${path.resolve(out)}`);
}