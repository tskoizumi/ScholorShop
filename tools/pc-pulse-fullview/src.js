(function () {
  'use strict';

  /* ============================================================
   * PC-PULSE FULLVIEW  (bookmarklet source)
   *
   * 重い長尺動画を大量に並べても詰まらないようにするための実装。
   *  - 動画は画面に入るまで src を持たない
   *  - 読み込みは同時 N 件までのキューで直列化
   *  - 画面外に出たら src を外して load() し、通信を「中断」する
   *  - 1 フレーム取れたら canvas でポスターを焼いて動画自体は解放する
   *  - 画像は blob 経由をやめ、失敗時だけ blob にフォールバック
   * ============================================================ */

  var CFG = {
    MAX_VIDEO_LOAD: 2,      // 動画メタデータの同時読込数
    MAX_IMAGE_LOAD: 4,      // 画像の同時読込数
    LOAD_MARGIN: '400px',   // ここまで近づいたら読む
    KEEP_MARGIN: '1500px',  // ここを超えたら画像を解放する
    META_TIMEOUT: 12000,    // 1 件あたりの読込タイムアウト(ms)
    POSTER_MAX: 320,        // 生成サムネの最大辺(px)
    HEAD_BYTES: 512 * 1024  // サムネ用に先頭から取るバイト数
  };

  /* ユーザコードはソースに埋めない。初回だけ聞いて localStorage に置く。
     build.js --usercode=... で焼き込んだ個人用ブックマークレットも作れる。 */
  var USERCODE = '__USERCODE__';
  if (USERCODE.indexOf('__') === 0) {
    USERCODE = '';
    try { USERCODE = localStorage.getItem('pcp_usercode') || ''; } catch (e) {}
    if (!USERCODE) {
      USERCODE = (window.prompt('x-photocapsule-usercode を入力してください') || '').trim();
      if (!USERCODE) { return; }
      try { localStorage.setItem('pcp_usercode', USERCODE); } catch (e) {}
    }
  }

  var H = {
    'accept': 'application/json, text/plain, */*',
    'x-photocapsule-plattoform': 'WebApp',
    'x-photocapsule-usercode': USERCODE,
    'x-photocapsule-version': '2.0.0'
  };

  /* ---------- 画面の初期化 ---------- */
  document.body.innerHTML = '';
  document.head.querySelectorAll('style, link, meta[name="viewport"]').forEach(function (e) { e.remove(); });
  var meta = document.createElement('meta');
  meta.name = 'viewport';
  meta.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no';
  document.head.appendChild(meta);

  var s = document.createElement('style');
  s.innerHTML = 'body{background:#f0f2f5;color:#1c1e21;font-family:sans-serif;margin:0;padding-top:110px;}'
    + 'header{position:fixed;top:0;left:0;right:0;background:#fff;border-bottom:1px solid #ddd;padding:10px 15px;z-index:9999;box-shadow:0 2px 8px rgba(0,0,0,0.1);}'
    + '.nav{max-width:1200px;margin:0 auto;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;}'
    + '.nav-title{font-weight:900;font-size:20px;color:#007bff;}'
    + '.input-set{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:13px;}'
    + 'input[type=number]{width:50px;padding:8px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:16px;}'
    + 'label.opt{display:flex;align-items:center;gap:4px;cursor:pointer;user-select:none;}'
    + 'button{cursor:pointer;font-weight:bold;border:none;border-radius:6px;}'
    + '#go{background:#007bff;color:#fff;padding:8px 15px;}'
    + '#go:disabled{background:#9ec5f0;cursor:default;}'
    + '#feed{max-width:1200px;margin:0 auto;padding:15px;display:flex;flex-direction:column;gap:20px;}'
    + '.card{background:#fff;border-radius:12px;border:1px solid #ddd;box-shadow:0 4px 12px rgba(0,0,0,0.05);}'
    + '.card-header{padding:15px;border-bottom:1px solid #eee;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;}'
    + '.title{font-size:18px;font-weight:bold;margin:0;word-break:break-all;flex:1;min-width:200px;}'
    + '.dl-btn{background:#28a745;color:#fff;padding:10px 20px;font-size:14px;white-space:nowrap;}'
    + '.media-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;padding:15px;background:#f8f9fa;}'
    + '@media(min-width:768px){.media-grid{grid-template-columns:repeat(auto-fill,minmax(200px,1fr));}body{padding-top:90px;}}'
    + '.media-item{background:#000;border-radius:8px;overflow:hidden;position:relative;display:flex;align-items:center;justify-content:center;aspect-ratio:1;}'
    + '.media-item img,.media-item video{width:100%;height:100%;object-fit:contain;cursor:pointer;transition:transform 0.2s;background:#000;}'
    + '.media-item:hover img,.media-item:hover video{transform:scale(1.05);}'
    + '.zoom-btn{position:absolute;bottom:5px;right:5px;background:rgba(0,0,0,0.6);color:#fff;padding:6px;border-radius:4px;font-size:10px;z-index:2;}'
    + '.type-badge{position:absolute;top:5px;left:5px;padding:4px 6px;border-radius:4px;font-size:10px;color:#fff;pointer-events:none;z-index:2;}'
    + '.badge-vid{background:#e83e8c;}.badge-img{background:#17a2b8;}'
    + '.play-mark{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:46px;height:46px;border-radius:50%;background:rgba(0,0,0,0.55);color:#fff;font-size:18px;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:1;transition:opacity .2s;}'
    + '.media-item.is-ready .play-mark{opacity:.75;}'
    + '.spin{position:absolute;width:22px;height:22px;border:3px solid rgba(255,255,255,0.25);border-top-color:#fff;border-radius:50%;animation:sp 0.8s linear infinite;z-index:1;}'
    + '@keyframes sp{to{transform:rotate(360deg);}}'
    + '#status{font-size:12px;color:#007bff;font-weight:bold;text-align:center;width:100%;margin-top:5px;}'
    + '#overlay{display:none;position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.95);z-index:100000;flex-direction:column;}'
    + '.ov-tools{padding:15px;display:flex;justify-content:flex-end;gap:10px;background:linear-gradient(rgba(0,0,0,0.8),transparent);position:absolute;top:0;left:0;right:0;z-index:100001;}'
    + '.ov-btn{background:rgba(255,255,255,0.2);color:#fff;padding:10px 15px;font-size:14px;backdrop-filter:blur(5px);transition:0.3s;}'
    + '.ov-btn:hover{background:#fff;color:#000;}'
    + '#ov-content{flex:1;display:flex;align-items:center;justify-content:center;padding:60px 10px 10px 10px;width:100%;height:100%;box-sizing:border-box;}'
    + '#ov-content img,#ov-content video{max-width:100%;max-height:100%;object-fit:contain;box-shadow:0 0 20px rgba(0,0,0,0.5);}';
  document.head.appendChild(s);

  var r = document.createElement('div');
  r.innerHTML = '<header><div class="nav"><div class="nav-title">PC-PULSE FULLVIEW</div>'
    + '<div class="input-set"><span>P:</span><input id="ps" type="number" value="1" min="1"><span>~</span><input id="pe" type="number" value="1" min="1">'
    + '<label class="opt"><input id="vthumb" type="checkbox" checked>動画サムネ</label>'
    + '<label class="opt"><input id="vhover" type="checkbox" checked>ホバー再生</label>'
    + '<span>動画同時</span><input id="conc" type="number" value="2" min="1" max="6">'
    + '<button id="go">読込</button></div></div><div id="status">Ready</div></header>'
    + '<div id="feed"></div>'
    + '<div id="overlay"><div class="ov-tools"><button class="ov-btn" id="btn-fs">⛶ フルスクリーン</button><button class="ov-btn" id="btn-close">✖ 閉じる</button></div><div id="ov-content"></div></div>';
  document.body.appendChild(r);

  var sEl = document.getElementById('status');
  var fEl = document.getElementById('feed');
  var ov = document.getElementById('overlay');
  var ovC = document.getElementById('ov-content');
  var cbThumb = document.getElementById('vthumb');
  var cbHover = document.getElementById('vhover');
  var inConc = document.getElementById('conc');

  var baseMsg = 'Ready';
  function up(t) { baseMsg = t; paint(); }
  function paint() {
    var busy = vq.running + iq.running;
    var wait = vq.items.length + iq.items.length;
    sEl.innerText = baseMsg + (busy || wait ? '  [読込中 ' + busy + ' / 待機 ' + wait + ']' : '');
  }

  /* ============================================================
   * 同時実行数を絞るキュー
   * これが無いとスクロール中に数十本の動画が一斉に接続を奪い合い、
   * ブラウザの同時接続上限に張り付いて以降のリクエストが返らなくなる。
   * ============================================================ */
  function makeQueue(limit) {
    return {
      items: [], running: 0, limit: limit, paused: false,
      /* 同じ要素を二重に積まない */
      push: function (el, fn) {
        if (el.dataset.q === '1') { return; }
        el.dataset.q = '1';
        this.items.push({ el: el, fn: fn });
        this.pump();
      },
      /* 画面外に出たジョブは実行前に捨てる */
      drop: function (el) {
        this.items = this.items.filter(function (j) {
          if (j.el !== el) { return true; }
          j.el.dataset.q = '';
          return false;
        });
      },
      pump: function () {
        var self = this;
        while (!self.paused && self.running < self.limit && self.items.length) {
          var job = self.items.shift();
          if (job.el.dataset.want !== '1') { job.el.dataset.q = ''; continue; }
          self.running++;
          (function (el) {
            Promise.resolve().then(job.fn).catch(function () {}).then(function () {
              el.dataset.q = ''; self.running--; paint(); self.pump();
            });
          })(job.el);
        }
        paint();
      },
      pause: function () { this.paused = true; },
      resume: function () { this.paused = false; this.pump(); }
    };
  }
  var vq = makeQueue(CFG.MAX_VIDEO_LOAD);
  var iq = makeQueue(CFG.MAX_IMAGE_LOAD);

  inConc.onchange = function () {
    var n = Math.max(1, Math.min(6, parseInt(this.value, 10) || 2));
    this.value = n; vq.limit = n; vq.pump();
  };

  /* タブが裏に回っている間は読み込まない */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { vq.pause(); iq.pause(); }
    else if (ov.style.display !== 'flex') { vq.resume(); iq.resume(); }
  });

  /* ---------- 動画 ---------- */
  var playing = null;    /* 同時に再生するのは常に 1 本だけ */
  var hoverHeld = null;  /* ホバー用に src を保持している 1 本。次を触ったら解放する */

  /* サムネを canvas に焼くには crossOrigin='anonymous' が要る。
     CDN が CORS ヘッダを返さない場合は動画自体が読めなくなるので、
     オリジンごとに 1 回だけ試して結果を覚え、駄目なら付けずにやり直す。 */
  var corsByHost = {};
  function originOf(u) { try { return new URL(u, location.href).origin; } catch (e) { return '-'; } }

  function spinOn(v) {
    var p = v.parentNode; if (!p || p.querySelector('.spin')) { return; }
    var d = document.createElement('div'); d.className = 'spin'; p.appendChild(d);
  }
  function spinOff(v) {
    var p = v.parentNode; if (!p) { return; }
    var d = p.querySelector('.spin'); if (d) { d.remove(); }
  }

  /* src を外して load() する。pause() だけでは通信は止まらない。 */
  function unloadVideo(v) {
    if (playing === v) { playing = null; }
    if (hoverHeld === v) { hoverHeld = null; }
    /* 読込中に解放された場合、待っている Promise を解決しないと
       キューの実行枠が返らず、そのうち全部詰まる */
    if (v._fin) { v._fin(); }
    if (v._ac) { try { v._ac.abort(); } catch (e) {} v._ac = null; }
    try { v.pause(); } catch (e) {}
    if (v.getAttribute('src')) {
      v.removeAttribute('src');
      try { v.load(); } catch (e) {} /* ← ここで進行中のダウンロードが中断される */
    }
    v.preload = 'none';
    spinOff(v);
  }

  /* 1 フレームを canvas に焼いてポスターにし、動画本体は捨てる */
  function capturePoster(v) {
    if (v.dataset.poster === '1') { return false; }
    var w = v.videoWidth, h = v.videoHeight;
    if (!w || !h) { return false; }
    try {
      var c = document.createElement('canvas');
      var k = Math.min(1, CFG.POSTER_MAX / Math.max(w, h));
      c.width = Math.round(w * k); c.height = Math.round(h * k);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      v.poster = c.toDataURL('image/jpeg', 0.7);
      v.dataset.poster = '1';
      v.dataset.done = '1';
      return true;
    } catch (e) {
      /* 別オリジンで canvas が汚染されている場合はここに来る */
      return false;
    }
  }

  /* --- 方式A: 先頭 HEAD_BYTES だけ Range で取ってサムネを焼く ---
     preload='metadata' を指定しても Chromium はファイルを頭から流し込み続けるため、
     長尺動画では 1 枚のサムネのために数十MB 落ちてくる。
     先頭だけ切り出して blob として食わせれば、転送は必ず HEAD_BYTES で止まる。
     blob は same-origin 扱いなので canvas も汚染されない。 */
  function mimeOf(u) {
    if (/\.mp4/i.test(u)) { return 'video/mp4'; }
    if (/\.mov/i.test(u)) { return 'video/quicktime'; }
    if (/\.webm/i.test(u)) { return 'video/webm'; }
    return 'video/mp4';
  }

  function thumbFromHead(v) {
    var url = v.dataset.src;
    return new Promise(function (resolve, reject) {
      var ac = new AbortController();
      v._ac = ac;
      fetch(url, { headers: { Range: 'bytes=0-' + (CFG.HEAD_BYTES - 1) }, signal: ac.signal })
        .then(function (r2) {
          /* 206 が返らない = Range 非対応。全部落ちてくるので使わない */
          if (r2.status !== 206) { throw { fatal: true }; }
          return r2.blob();
        })
        .then(function (b) {
          var o = URL.createObjectURL(b.slice(0, b.size, mimeOf(url)));
          var t = setTimeout(function () { ng({ fatal: false }); }, 8000);
          function cleanup() {
            clearTimeout(t);
            v.removeEventListener('loadedmetadata', onMeta);
            v.removeEventListener('loadeddata', ok);
            v.removeEventListener('error', onErrEv);
            URL.revokeObjectURL(o);
          }
          function onMeta() { try { v.currentTime = 0.05; } catch (e) {} }
          function ok() {
            var got = capturePoster(v);
            cleanup(); unloadVideo(v);
            if (got) { resolve(); } else { reject({ fatal: false }); }
          }
          function onErrEv() { ng({ fatal: false }); }
          function ng(why) { cleanup(); unloadVideo(v); reject(why); }
          v.addEventListener('loadedmetadata', onMeta);
          v.addEventListener('loadeddata', ok);
          v.addEventListener('error', onErrEv);
          v.removeAttribute('crossorigin');
          v.preload = 'auto';          /* 相手は 512KB の blob なので auto で問題ない */
          v.src = o;
          try { v.load(); } catch (e) {}
        })
        .catch(function (e) {
          v._ac = null;
          reject(e && e.fatal !== undefined ? e : { fatal: true });
        });
    });
  }

  /* --- 方式B: 従来どおり video 要素に URL を渡す（方式A が使えない相手用） --- */
  function loadViaElement(v) {
    return new Promise(function (res) {
      if (v.dataset.want !== '1' || v.dataset.done === '1') { return res(); }
      var settled = false;
      var org = originOf(v.dataset.src);
      var tryCors = corsByHost[org] !== false;
      function fin() {
        if (settled) { return; } settled = true;
        clearTimeout(to);
        v._fin = null;
        v.removeEventListener('loadedmetadata', onMeta);
        v.removeEventListener('loadeddata', onData);
        v.removeEventListener('error', onErr);
        spinOff(v);
        res();
      }
      v._fin = fin;
      function onMeta() {
        try { v.currentTime = Math.min(0.1, (v.duration || 1) / 10); } catch (e) {}
      }
      function onData() {
        if (corsByHost[org] === undefined) { corsByHost[org] = true; }
        v.parentNode && v.parentNode.classList.add('is-ready');
        /* ポスターが焼けたら以後この動画は一切通信しない */
        if (capturePoster(v)) { unloadVideo(v); }
        fin();
      }
      function onErr() {
        /* CORS 付きで落ちた初回は、CORS 無しで一度だけやり直す */
        if (tryCors && corsByHost[org] === undefined) {
          corsByHost[org] = false;
          unloadVideo(v);
          v.removeAttribute('crossorigin');
          fin();
          if (v.dataset.want === '1') { vq.push(v, function () { return loadViaElement(v); }); }
          return;
        }
        unloadVideo(v); fin();
      }
      var to = setTimeout(onErr, CFG.META_TIMEOUT);
      v.addEventListener('loadedmetadata', onMeta);
      v.addEventListener('loadeddata', onData);
      v.addEventListener('error', onErr);
      spinOn(v);
      if (tryCors) { v.crossOrigin = 'anonymous'; } else { v.removeAttribute('crossorigin'); }
      v.preload = 'metadata';
      v.src = v.dataset.src + '#t=0.1';
      try { v.load(); } catch (e) {}
    });
  }

  /* オリジンごとに方式A が使えるか覚える */
  var rangeByHost = {};

  function loadVideo(v) {
    if (v.dataset.want !== '1' || v.dataset.done === '1') { return Promise.resolve(); }
    var org = originOf(v.dataset.src);
    if (rangeByHost[org] === false) { return loadViaElement(v); }
    spinOn(v);
    return thumbFromHead(v).then(function () {
      rangeByHost[org] = true;
      v.parentNode && v.parentNode.classList.add('is-ready');
      spinOff(v);
    }, function (why) {
      spinOff(v);
      /* Range が効かない相手なら以後この方式は諦める。
         このファイルだけ先頭 512KB で絵が出なかった場合は、その 1 本だけ方式B。 */
      if (why && why.fatal) { rangeByHost[org] = false; }
      if (v.dataset.want !== '1') { return; }
      return loadViaElement(v);
    });
  }

  /* ---------- 画像 ---------- */
  /* content_url は署名付き URL なので普通は素の src で通る。
     通らなかった時だけ独自ヘッダ付き fetch → blob に落とす。 */
  function loadImage(img) {
    return new Promise(function (res) {
      if (img.dataset.want !== '1' || img.getAttribute('src')) { return res(); }
      var url = img.dataset.src, settled = false;
      function fin() {
        if (settled) { return; } settled = true;
        clearTimeout(to);
        img._fin = null;
        img.removeEventListener('load', fin);
        img.removeEventListener('error', onErr);
        spinOff(img);
        res();
      }
      function onErr() {
        /* 素の src で駄目だった時だけ、独自ヘッダ付き fetch → blob に落とす */
        var ac = new AbortController();
        img._ac = ac;
        fetch(url, { headers: H, signal: ac.signal })
          .then(function (r2) { return r2.blob(); })
          .then(function (b) {
            if (img.dataset.want !== '1' || settled) { return; }
            var o = URL.createObjectURL(b);
            img.dataset.obj = o;
            img.src = o;
          })
          .catch(function () {})
          .then(fin);
      }
      img._fin = fin;
      var to = setTimeout(fin, 20000);
      img.addEventListener('load', fin);
      img.addEventListener('error', onErr, { once: true });
      spinOn(img);
      img.decoding = 'async';
      img.src = url;
    });
  }

  function unloadImage(img) {
    if (img._ac) { try { img._ac.abort(); } catch (e) {} img._ac = null; }
    if (img._fin) { img._fin(); }
    if (img.dataset.obj) { URL.revokeObjectURL(img.dataset.obj); img.dataset.obj = ''; }
    img.removeAttribute('src');
    spinOff(img);
  }

  /* ---------- 監視 ---------- */
  /* 近づいたら読む / 動画は離れたら即解放 */
  var ioLoad = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      var el = e.target;
      if (e.isIntersecting) {
        el.dataset.want = '1';
        if (el.tagName === 'VIDEO') {
          if (el.dataset.done === '1' || !cbThumb.checked) { return; }
          vq.push(el, function () { return loadVideo(el); });
        } else if (!el.getAttribute('src')) {
          iq.push(el, function () { return loadImage(el); });
        }
      } else {
        el.dataset.want = '';
        if (el.tagName === 'VIDEO') {
          /* ポスターは属性として残るので、解放しても見た目は変わらない */
          vq.drop(el);
          unloadVideo(el);
        } else {
          iq.drop(el);
        }
      }
    });
  }, { rootMargin: CFG.LOAD_MARGIN });

  /* だいぶ離れた画像はメモリごと手放す。
     want フラグも落としておかないと、戻ってきた時に ioLoad が
     「状態が変わっていない」と判断して読み直してくれない。 */
  var ioKeep = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting && e.target.getAttribute('src')) {
        e.target.dataset.want = '';
        unloadImage(e.target);
      }
    });
  }, { rootMargin: CFG.KEEP_MARGIN });

  /* 取りこぼし対策: 画面内なのに中身が無いものを定期的に拾い直す */
  setInterval(function () {
    if (document.hidden || ov.style.display === 'flex') { return; }
    var vh = window.innerHeight, m = 200;
    fEl.querySelectorAll('img,video').forEach(function (el) {
      var b = el.getBoundingClientRect();
      if (b.bottom < -m || b.top > vh + m) { return; }
      if (el.tagName === 'IMG') {
        if (el.getAttribute('src')) { return; }
        el.dataset.want = '1';
        iq.push(el, function () { return loadImage(el); });
      } else {
        if (el.dataset.done === '1' || el.getAttribute('src') || !cbThumb.checked) { return; }
        el.dataset.want = '1';
        vq.push(el, function () { return loadVideo(el); });
      }
    });
  }, 1500);

  cbThumb.onchange = function () {
    if (this.checked) {
      /* 表示中のものだけ読み直す */
      fEl.querySelectorAll('video').forEach(function (v) {
        if (v.dataset.want === '1' && v.dataset.done !== '1') { vq.push(v, function () { return loadVideo(v); }); }
      });
    } else {
      vq.items.forEach(function (j) { j.el.dataset.q = ''; });
      vq.items = [];
      fEl.querySelectorAll('video').forEach(function (v) { if (v.dataset.done !== '1') { unloadVideo(v); } });
      paint();
    }
  };

  /* ---------- オーバーレイ ---------- */
  function closeOverlay() {
    ov.style.display = 'none';
    var m = ovC.firstElementChild;
    if (m && m.tagName === 'VIDEO') { m.pause(); m.removeAttribute('src'); try { m.load(); } catch (e) {} }
    ovC.innerHTML = '';
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); }
    if (!document.hidden) { vq.resume(); iq.resume(); }
  }
  document.getElementById('btn-close').onclick = closeOverlay;
  document.getElementById('btn-fs').onclick = function () {
    var m = ovC.firstElementChild; if (!m) { return; }
    if (!document.fullscreenElement) {
      if (m.requestFullscreen) { m.requestFullscreen(); }
      else if (m.webkitRequestFullscreen) { m.webkitRequestFullscreen(); }
      else if (m.webkitEnterFullscreen) { m.webkitEnterFullscreen(); }
    } else if (document.exitFullscreen) { document.exitFullscreen(); }
  };
  ov.onclick = function (e) { if (e.target === ov || e.target === ovC) { closeOverlay(); } };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && ov.style.display === 'flex') { closeOverlay(); }
  });

  /* 拡大中は帯域を全部そちらに回す */
  function zoom(el) {
    if (playing) { try { playing.pause(); } catch (e) {} playing = null; }
    vq.pause(); iq.pause();
    ovC.innerHTML = '';
    var m;
    if (el.tagName === 'VIDEO') {
      m = document.createElement('video');
      m.controls = true;
      m.setAttribute('playsinline', '');
      m.preload = 'auto';
      if (el.poster) { m.poster = el.poster; }
      m.src = el.dataset.src;
      m.play().catch(function () {});
    } else {
      m = document.createElement('img');
      m.src = el.getAttribute('src') || el.dataset.src; /* 読み済みなら再取得しない */
    }
    ovC.appendChild(m);
    ov.style.display = 'flex';
  }

  /* ---------- 一括ダウンロード ---------- */
  function dlBatch(id, t) {
    vq.pause(); iq.pause();
    up('保存準備中: ' + t);
    fetch('https://api.photo-capsule-puls.net/v1/watchwords/download.json?watchword_id=' + id, { headers: H })
      .then(function (res) { return res.json(); })
      .then(function (j) {
        var fs = j.data.ContentsDownloadDetail;
        var i = 0;
        (function step() {
          if (i >= fs.length) {
            up('完了: ' + t);
            if (ov.style.display !== 'flex' && !document.hidden) { vq.resume(); iq.resume(); }
            return;
          }
          var a = document.createElement('a');
          a.href = fs[i].content_url;
          a.download = t + '_' + (i + 1);
          a.click();
          i++;
          up('保存中 ' + i + '/' + fs.length + ': ' + t);
          setTimeout(step, 400);
        })();
      })
      .catch(function () {
        up('保存失敗: ' + t);
        if (ov.style.display !== 'flex' && !document.hidden) { vq.resume(); iq.resume(); }
      });
  }

  /* ---------- カード描画 ---------- */
  function renderCard(t, id, files) {
    var c = document.createElement('div');
    c.className = 'card';

    var head = document.createElement('div');
    head.className = 'card-header';
    var h2 = document.createElement('h2');
    h2.className = 'title';
    h2.textContent = t;                       /* innerHTML 埋め込みをやめる */
    var dl = document.createElement('button');
    dl.className = 'dl-btn';
    dl.textContent = '一括ダウンロード';
    dl.onclick = function () { dlBatch(id, t); };
    head.appendChild(h2); head.appendChild(dl);

    var grid = document.createElement('div');
    grid.className = 'media-grid';

    var foot = document.createElement('div');
    foot.style.cssText = 'padding:10px 15px;font-size:12px;color:#888;';
    foot.textContent = 'ID: ' + id + ' | ' + files.length + ' items';

    c.appendChild(head); c.appendChild(grid); c.appendChild(foot);
    fEl.appendChild(c);

    files.forEach(function (f) {
      var isVid = /\.(mp4|mov|m4v|webm)/i.test(f.content_url);
      var item = document.createElement('div');
      item.className = 'media-item';

      var media = document.createElement(isVid ? 'video' : 'img');
      media.dataset.src = f.content_url;      /* src はまだ入れない。ここが肝 */

      if (isVid) {
        media.preload = 'none';
        media.muted = true;
        media.loop = true;
        media.setAttribute('playsinline', '');
        media.disableRemotePlayback = true;
        media.onmouseenter = function () {
          if (!cbHover.checked || ov.style.display === 'flex') { return; }
          if (playing && playing !== media) { try { playing.pause(); } catch (e) {} }
          playing = media;
          if (!media.getAttribute('src')) {
            /* 前にホバーした 1 本はここで手放す。保持は常に 1 本だけ。 */
            if (hoverHeld && hoverHeld !== media) { unloadVideo(hoverHeld); }
            hoverHeld = media;
            media.preload = 'metadata';   /* auto にすると全編落としに行く */
            media.src = media.dataset.src;
          }
          media.play().catch(function () {});
        };
        media.onmouseleave = function () {
          if (playing === media) { playing = null; }
          try { media.pause(); } catch (e) {}
          /* まだポスターが無いなら、フレームがある今のうちに焼いておく */
          if (media.dataset.done !== '1') { capturePoster(media); }
          /* src はあえて残す。同じものにもう一度ホバーした時に再ダウンロードしないため。
             画面外に出た時か、別の動画をホバーした時に解放される。 */
        };
        var mark = document.createElement('div');
        mark.className = 'play-mark';
        mark.textContent = '▶';
        item.appendChild(mark);
      } else {
        ioKeep.observe(media);
      }

      media.onclick = function () { zoom(media); };

      var badge = document.createElement('div');
      badge.className = 'type-badge ' + (isVid ? 'badge-vid' : 'badge-img');
      badge.textContent = isVid ? 'VIDEO' : 'IMAGE';

      var zBtn = document.createElement('button');
      zBtn.className = 'zoom-btn';
      zBtn.textContent = '全画面';
      zBtn.onclick = function (e) { e.stopPropagation(); zoom(media); };

      item.appendChild(badge);
      item.appendChild(media);
      item.appendChild(zBtn);
      grid.appendChild(item);

      ioLoad.observe(media);
    });
  }

  /* ---------- 取得 ---------- */
  function clearFeed() {
    fEl.querySelectorAll('video').forEach(unloadVideo);
    fEl.querySelectorAll('img').forEach(unloadImage);
    fEl.querySelectorAll('img,video').forEach(function (m) { ioLoad.unobserve(m); ioKeep.unobserve(m); });
    vq.items = []; iq.items = [];
    vq.running = 0; iq.running = 0;
    fEl.innerHTML = '';
  }

  function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

  document.getElementById('go').onclick = async function () {
    var ps = parseInt(document.getElementById('ps').value, 10);
    var pe = parseInt(document.getElementById('pe').value, 10);
    this.disabled = true;
    clearFeed();
    for (var p = ps; p <= pe; p++) {
      up('ページ ' + p + ' 解析中...');
      try {
        var targetUrl = p === 1
          ? 'https://www.photo-capsule-puls.net/?searchType=noCoin'
          : 'https://www.photo-capsule-puls.net/Watchwords/index/page:' + p + '/sort:is_intimeout/direction:DESC?searchType=noCoin';
        var res = await fetch(targetUrl);
        var h = await res.text();
        var d = new DOMParser().parseFromString(h, 'text/html');
        var nodes = Array.from(d.querySelectorAll('.list .title, .list-item .title, .watchword .title, .card .title, article .title, li .title, .post-title, .title'));
        var ts = Array.from(new Set(nodes.map(function (el) { return el.innerText.trim(); }).filter(function (t) { return t.length > 0; })));
        for (var i = 0; i < ts.length; i++) {
          var w = ts[i];
          up('ページ ' + p + ' : ' + (i + 1) + '/' + ts.length + ' ' + w);
          try {
            var sR = await fetch('https://api.photo-capsule-puls.net/v1/watchwords/search.json?watchword=' + encodeURIComponent(w), { headers: H });
            if (!sR.ok) { continue; }
            var sJ = await sR.json();
            var id = (sJ.data && sJ.data.Watchword && sJ.data.Watchword.id) || (sJ.data && sJ.data.id);
            if (!id) { continue; }
            var dR = await fetch('https://api.photo-capsule-puls.net/v1/watchwords/download.json?watchword_id=' + id, { headers: H });
            if (!dR.ok) { continue; }
            var dJ = await dR.json();
            if (dJ.success && dJ.data && dJ.data.ContentsDownloadDetail) {
              renderCard(w, id, dJ.data.ContentsDownloadDetail);
            }
          } catch (err) { console.error('Item skip:', err); }
          await sleep(300);
        }
      } catch (err) { console.error('Page err:', err); }
    }
    up('全件取得完了');
    this.disabled = false;
  };
})();
