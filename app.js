(() => {
  "use strict";
  const MAX = 4096;
  const TILE = 4096;
  const $ = (s) => document.querySelector(s);
  const ui = {
    drop: $("#drop-zone"), input: $("#file-input"), job: $("#job"), name: $("#file-name"), meta: $("#file-meta"),
    summary: $("#summary"), start: $("#start"), reset: $("#reset"), processing: $("#processing"),
    label: $("#progress-label"), value: $("#progress-value"), bar: $("#progress-bar"), error: $("#error"),
    done: $("#done"), doneText: $("#done-text"), download: $("#download")
  };
  let state = null;
  let lastDownload = null;

  const fmt = (n) => new Intl.NumberFormat("zh-CN").format(n || 0);
  const sizeText = (n) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID().toUpperCase();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16);
    }).toUpperCase();
  };
  function progress(value, label) {
    const n = Math.max(0, Math.min(100, Math.round(value)));
    ui.processing.hidden = false; ui.value.textContent = `${n}%`; ui.bar.style.width = `${n}%`; ui.label.textContent = label;
  }
  function fail(error) {
    ui.error.hidden = false; ui.error.textContent = error instanceof Error ? error.message : String(error);
  }
  function clearMessages() { ui.error.hidden = true; ui.done.hidden = true; }
  function frameOf(layer) {
    const f = layer?.frame || {}; return { x: +f.x || 0, y: +f.y || 0, width: Math.max(.01, +f.width || 1), height: Math.max(.01, +f.height || 1) };
  }
  function imageRef(layer) { return layer?._class === "bitmap" ? layer.image?._ref?.replace(/^images\//, "") : null; }
  function imageSize(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint32(16), height: v.getUint32(20), mime: "image/png" };
    }
    if (b.length >= 10 && String.fromCharCode(b[0], b[1], b[2]) === "GIF") {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { width: v.getUint16(6, true), height: v.getUint16(8, true), mime: "image/gif" };
    }
    if (b.length > 10 && b[0] === 0xff && b[1] === 0xd8) {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength); let o = 2;
      while (o + 9 < b.length) { if (b[o] !== 0xff) { o++; continue; } const m = b[o + 1], len = v.getUint16(o + 2); if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(m)) return { width: v.getUint16(o + 7), height: v.getUint16(o + 5), mime: "image/jpeg" }; if (len < 2) break; o += 2 + len; }
    }
    return null;
  }
  function walk(value, visit) {
    if (Array.isArray(value)) { for (const item of value) walk(item, visit); return; }
    if (!value || typeof value !== "object") return;
    visit(value); for (const child of Object.values(value)) walk(child, visit);
  }
  function countDocument(pages) {
    const result = { pages: pages.length, artboards: 0, layers: 0, bitmaps: 0, refs: new Map() };
    for (const page of pages) walk(page, layer => {
      if (!layer._class) return; result.layers++;
      if (layer._class === "artboard" || layer._class === "symbolMaster") result.artboards++;
      const ref = imageRef(layer); if (ref) { result.bitmaps++; const list = result.refs.get(ref) || []; list.push(layer); result.refs.set(ref, list); }
    });
    return result;
  }
  async function readSketch(file) {
    if (!file?.name.toLowerCase().endsWith(".sketch")) throw new Error("璇烽€夋嫨 .sketch 鏂囦欢銆?);
    progress(3, "姝ｅ湪璇诲彇 Sketch 鍘嬬缉鍖呪€?);
    const zip = await JSZip.loadAsync(await file.arrayBuffer(), { checkCRC32: false });
    const docEntry = zip.file("document.json"), metaEntry = zip.file("meta.json");
    if (!docEntry || !metaEntry) throw new Error("鏂囦欢缂哄皯 document.json 鎴?meta.json锛屼笉鏄湁鏁堢殑 Sketch 鏂囨。銆?);
    const documentData = JSON.parse(await docEntry.async("string"));
    const meta = JSON.parse(await metaEntry.async("string"));
    const pages = [], pageFiles = [];
    for (const pageRef of documentData.pages || []) {
      const name = `${pageRef._ref}.json`, entry = zip.file(name); if (!entry) throw new Error(`缂哄皯椤甸潰鏁版嵁锛?{name}`);
      pages.push(JSON.parse(await entry.async("string"))); pageFiles.push(name);
    }
    const stats = countDocument(pages); const images = new Map(); let checked = 0;
    for (const ref of stats.refs.keys()) {
      const entry = zip.file(`images/${ref}`) || zip.file(ref); if (!entry) continue;
      const bytes = await entry.async("uint8array"), dimensions = imageSize(bytes);
      images.set(ref, { ref, path: zip.file(`images/${ref}`) ? `images/${ref}` : ref, bytes, ...dimensions });
      checked++; if (checked % 8 === 0) progress(4 + checked / Math.max(1, stats.refs.size) * 10, `姝ｅ湪妫€鏌ュ浘鐗?${checked}/${stats.refs.size}鈥);
    }
    const oversized = [...images.values()].filter(x => x.width > MAX || x.height > MAX);
    return { file, zip, meta, documentData, pages, pageFiles, stats, images, oversized };
  }
  async function bitmapFrom(asset) {
    return createImageBitmap(new Blob([asset.bytes], { type: asset.mime || "image/png" }));
  }
  async function canvasPng(bitmap, sx, sy, sw, sh, dw = sw, dh = sh) {
    const canvas = document.createElement("canvas"); canvas.width = dw; canvas.height = dh;
    const ctx = canvas.getContext("2d", { alpha: true });
    ctx.clearRect(0, 0, dw, dh); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(v => v ? resolve(v) : reject(new Error("娴忚鍣ㄦ棤娉曠紪鐮?PNG 鍥剧墖銆?)), "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
  }
  function neutralStyle(style) {
    const s = clone(style || { _class: "style" }); s.do_objectID = uuid(); s.fills = []; s.borders = []; s.shadows = []; s.innerShadows = [];
    if (s.blur) s.blur.isEnabled = false; if (s.colorControls) s.colorControls.isEnabled = false;
    if (s.contextSettings) { s.contextSettings.opacity = 1; s.contextSettings.blendMode = 0; }
    return s;
  }
  function tiledGroup(layer, asset) {
    const original = clone(layer), f = frameOf(layer); const children = [];
    for (const tile of asset.tiles) {
      const child = clone(layer); child.do_objectID = uuid(); child.name = `${layer.name || "浣嶅浘"} 路 鍒嗗潡 ${tile.column + 1}-${tile.row + 1}`;
      child.frame = { _class: "rect", constrainProportions: true, x: tile.x / asset.width * f.width, y: tile.y / asset.height * f.height, width: tile.width / asset.width * f.width, height: tile.height / asset.height * f.height };
      child.rotation = 0; child.isFlippedHorizontal = false; child.isFlippedVertical = false; child.hasClippingMask = false; child.clippingMaskMode = 0;
      child.style = neutralStyle(layer.style); child.image = { _class: "MSJSONFileReference", _ref_class: "MSImageData", _ref: tile.path };
      child.fillReplacesImage = false; child.clippingMask = "{{0, 0}, {1, 1}}"; children.push(child);
    }
    original._class = "group"; original.name = `${layer.name || "浣嶅浘"} [鏃犳崯鍒嗗潡]`; original.layers = children;
    original.frame = { ...(layer.frame || {}), x: f.x, y: f.y, width: f.width, height: f.height, constrainProportions: false };
    original.hasClickThrough = false; original.groupLayout = { _class: "MSImmutableFreeformGroupLayout" };
    delete original.image; delete original.clippingMask; delete original.fillReplacesImage; delete original.intendedDPI;
    return original;
  }
  function transformTree(value, assets, report) {
    if (Array.isArray(value)) return value.map(v => transformTree(v, assets, report));
    if (!value || typeof value !== "object") return value;
    const ref = imageRef(value), asset = ref ? assets.get(ref) : null;
    if (asset?.oversized) {
      const f = frameOf(value);
      if (f.width > MAX || f.height > MAX) { report.tiledLayers++; return tiledGroup(value, asset); }
      const copy = clone(value); copy.image._ref = asset.path; report.safeLayers++; return copy;
    }
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = transformTree(child, assets, report);
    return out;
  }
  async function prepareAsset(job, asset, index) {
    const blob = new Blob([asset.bytes], { type: asset.mime || "image/png" });
    const bitmap = await createImageBitmap(blob); const scale = Math.min(1, MAX / asset.width, MAX / asset.height);
    const safeW = Math.max(1, Math.floor(asset.width * scale)), safeH = Math.max(1, Math.floor(asset.height * scale));
    progress(18 + index / Math.max(1, job.oversized.length) * 50, `淇瓒呭ぇ鍥剧墖 ${index + 1}/${job.oversized.length} 路 ${asset.width}脳${asset.height}`);
    const safeBytes = await canvasPng(bitmap, 0, 0, asset.width, asset.height, safeW, safeH);
    job.zip.file(asset.path, safeBytes, { binary: true }); asset.oversized = true; asset.safeWidth = safeW; asset.safeHeight = safeH; asset.path = asset.path.startsWith("images/") ? asset.path : `images/${asset.ref}`;
    asset.tiles = [];
    const needsTiles = (job.stats.refs.get(asset.ref) || []).some(layer => { const f = frameOf(layer); return f.width > MAX || f.height > MAX; });
    if (needsTiles) {
      let n = 0;
      for (let y = 0, row = 0; y < asset.height; y += TILE, row++) for (let x = 0, column = 0; x < asset.width; x += TILE, column++) {
        const width = Math.min(TILE, asset.width - x), height = Math.min(TILE, asset.height - y);
        const region = await createImageBitmap(blob, x, y, width, height);
        const bytes = await canvasPng(region, 0, 0, width, height); region.close?.();
        const path = `images/sketchshift-${asset.ref.replace(/\.[^.]+$/, "")}-${row}-${column}.png`;
        job.zip.file(path, bytes, { binary: true }); asset.tiles.push({ path, x, y, width, height, row, column }); n++;
      }
    }
    bitmap.close?.(); return { safeBytes, tiles: asset.tiles.length };
  }
  async function verify(job, pages) {
    const refs = new Set(); for (const page of pages) walk(page, layer => { const ref = imageRef(layer); if (ref) refs.add(ref.startsWith("images/") ? ref : `images/${ref}`); });
    let missing = 0, oversize = 0, checked = 0;
    for (const ref of refs) {
      const entry = job.zip.file(ref) || job.zip.file(ref.replace(/^images\//, "")); if (!entry) { missing++; continue; }
      const bytes = await entry.async("uint8array"), s = imageSize(bytes); if (s && (s.width > MAX || s.height > MAX)) oversize++;
      checked++;
    }
    for (const page of pages) JSON.stringify(page);
    if (missing || oversize) throw new Error(`鑷澶辫触锛氱己澶卞浘鐗?${missing}锛屼粛瓒呴檺鍥剧墖 ${oversize}銆俙);
    return { refs: checked, missing, oversize };
  }
  async function convert() {
    clearMessages(); ui.start.disabled = true;
    try {
      const job = state; const report = { tiledLayers: 0, safeLayers: 0, tileImages: 0 };
      if (!job.oversized.length) progress(40, "娌℃湁瓒呴檺鍥剧墖锛屾鍦ㄤ繚鐣欏師濮嬬粨鏋勨€?);
      for (let i = 0; i < job.oversized.length; i++) { const r = await prepareAsset(job, job.oversized[i], i); report.tileImages += r.tiles; await new Promise(r => setTimeout(r, 0)); }
      progress(70, "姝ｅ湪閲嶅啓瓒呴檺浣嶅浘寮曠敤鈥?);
      const pages = job.pages.map(page => transformTree(page, job.images, report));
      for (let i = 0; i < pages.length; i++) job.zip.file(job.pageFiles[i], JSON.stringify(pages[i]), { binary: false });
      progress(77, "姝ｅ湪鎵ц缁撴瀯鍜屽浘鐗囧昂瀵歌嚜妫€鈥?); const audit = await verify(job, pages);
      progress(84, "姝ｅ湪鎵撳寘鍏煎鐗?Sketch鈥?);
      const blob = await job.zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 }, streamFiles: true }, m => progress(84 + m.percent * .15, `姝ｅ湪鍘嬬缉鎵撳寘鈥?${Math.round(m.percent)}%`));
      const name = job.file.name.replace(/\.sketch$/i, "-Figma鍏煎鐗?sketch"); lastDownload = { blob, name };
      triggerDownload(blob, name); progress(100, "澶勭悊瀹屾垚");
      ui.done.hidden = false; ui.doneText.textContent = `淇 ${job.oversized.length} 寮犺秴闄愬浘鐗囷紝鐢熸垚 ${report.tileImages} 涓師鍍忕礌鍒嗗潡锛?{report.tiledLayers} 涓ぇ灏哄鍥惧眰宸插垎鍧楋紝${report.safeLayers} 涓缉灏忎娇鐢ㄥ浘灞備繚鐣欏厖瓒冲儚绱犮€傛鏌?${audit.refs} 涓浘鐗囧紩鐢紝鏃犵己澶便€佹棤瓒呴檺銆俙;
    } catch (error) { fail(error); }
    finally { ui.start.disabled = false; }
  }
  function triggerDownload(blob, name) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function choose(file) {
    clearMessages(); ui.job.hidden = true; ui.drop.hidden = false;
    try {
      state = await readSketch(file); ui.name.textContent = file.name; ui.meta.textContent = `${sizeText(file.size)} 路 Sketch ${state.meta.appVersion || "鏈煡鐗堟湰"}`;
      ui.summary.innerHTML = `<div class="stat"><b>${state.stats.pages}</b><span>椤甸潰</span></div><div class="stat"><b>${state.stats.artboards}</b><span>鐢绘澘/缁勪欢</span></div><div class="stat"><b>${fmt(state.stats.layers)}</b><span>鍥惧眰</span></div><div class="stat"><b>${state.oversized.length}</b><span>瓒呴檺鍥剧墖</span></div>`;
      ui.drop.hidden = true; ui.job.hidden = false; ui.processing.hidden = true;
    } catch (error) { ui.processing.hidden = true; fail(error); }
  }
  function reset() { state = null; lastDownload = null; ui.input.value = ""; ui.job.hidden = true; ui.processing.hidden = true; ui.done.hidden = true; ui.drop.hidden = false; clearMessages(); }
  ui.input.addEventListener("change", () => ui.input.files[0] && choose(ui.input.files[0]));
  ui.drop.addEventListener("dragover", e => { e.preventDefault(); ui.drop.classList.add("drag"); });
  ui.drop.addEventListener("dragleave", () => ui.drop.classList.remove("drag"));
  ui.drop.addEventListener("drop", e => { e.preventDefault(); ui.drop.classList.remove("drag"); if (e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]); });
  ui.start.addEventListener("click", convert); ui.reset.addEventListener("click", reset);
  ui.download.addEventListener("click", () => lastDownload && triggerDownload(lastDownload.blob, lastDownload.name));
  window.__SketchShiftNative = { imageSize, frameOf, countDocument, transformTree, verify };
})();

