/* RKR website concepts: page runtime, color palette switcher and motion layer. */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  var params = new URLSearchParams(location.search);
  var PREVIEW = params.has('preview');
  var SITE = window.RKR_SITE || { id: 'x', name: 'Website', palettes: [] };
  var REDUCED = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var XHTML = 'http://www.w3.org/1999/xhtml';
  if (PREVIEW) root.classList.add('rkr-preview');

  /* ------------------------------------------------------------------ */
  /* 1. Template runtime: fills each page from its data and re-renders   */
  /*    when a filter is clicked.                                        */
  /* ------------------------------------------------------------------ */
  var HOLE = /\{\{([^}]*)\}\}/g, WHOLE = /^\s*\{\{([^}]*)\}\}\s*$/;

  function lookup(scope, path) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    var parts = path.split('.'), v = scope;
    for (var i = 0; i < parts.length; i++) { if (v == null) return undefined; v = v[parts[i]]; }
    return v;
  }
  function fill(str, scope) {
    return str.replace(HOLE, function (_, p) { var v = lookup(scope, p); return v == null || v === false ? '' : String(v); });
  }
  function listen(el, name) {
    el.__dcOn = el.__dcOn || {};
    if (el.__dcOn[name]) return;
    el.__dcOn[name] = true;
    el.addEventListener(name, function (ev) { var h = el.__dc && el.__dc[name]; if (typeof h === 'function') h(ev); });
  }
  function build(node, scope, out) {
    if (node.nodeType === 3) {
      var t = node.nodeValue;
      out.push(doc.createTextNode(t.indexOf('{{') > -1 ? fill(t, scope) : t));
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = node.localName, i, kids = node.childNodes;
    if (tag === 'rk-each') {
      var m = WHOLE.exec(node.getAttribute('list') || ''), list = m ? lookup(scope, m[1]) : null, as = node.getAttribute('as') || 'item';
      if (!list || !list.length) return;
      for (var n = 0; n < list.length; n++) {
        var child = Object.create(scope); child[as] = list[n]; child.$index = n;
        for (i = 0; i < kids.length; i++) build(kids[i], child, out);
      }
      return;
    }
    if (tag === 'rk-if') {
      var c = WHOLE.exec(node.getAttribute('value') || '');
      if (c && lookup(scope, c[1])) for (i = 0; i < kids.length; i++) build(kids[i], scope, out);
      return;
    }
    var el = node.namespaceURI === XHTML ? doc.createElement(tag) : doc.createElementNS(node.namespaceURI, tag);
    var attrs = node.attributes, handlers = null;
    for (i = 0; i < attrs.length; i++) {
      var name = attrs[i].name, val = attrs[i].value;
      var w = WHOLE.exec(val);
      if (w) {
        var v = lookup(scope, w[1]);
        if (name.indexOf('on') === 0 && typeof v === 'function') { (handlers = handlers || {})[name.slice(2).toLowerCase()] = v; continue; }
        if (name.indexOf('on') === 0) continue;
        if (v === true) el.setAttribute(name, '');
        else if (v !== false && v != null) el.setAttribute(name, String(v));
      } else {
        el.setAttribute(name, val.indexOf('{{') > -1 ? fill(val, scope) : val);
      }
    }
    if (handlers) { el.__dc = handlers; for (var ev in handlers) listen(el, ev); }
    if (tag === 'video') {
      if (el.hasAttribute('muted')) { el.muted = true; el.defaultMuted = true; }
      if (PREVIEW) el.removeAttribute('autoplay');
    }
    if (tag === 'img') el.decoding = 'async';
    var inner = [];
    for (i = 0; i < kids.length; i++) build(kids[i], scope, inner);
    for (i = 0; i < inner.length; i++) el.appendChild(inner[i]);
    /* "Years in business" figures are worked out from the founding year, so they never go stale. */
    if (el.hasAttribute('data-since')) {
      var since = parseInt(el.getAttribute('data-since'), 10), years = new Date().getFullYear() - since;
      if (since > 1800 && years > 0) el.textContent = String(years);
    }
    out.push(el);
  }
  /* Update the live page to match a fresh render, touching only what changed. */
  function morph(parent, fresh) {
    var old = Array.prototype.slice.call(parent.childNodes), n = Math.max(old.length, fresh.length);
    for (var i = 0; i < n; i++) {
      var a = old[i], b = fresh[i];
      if (!b) { parent.removeChild(a); continue; }
      if (!a) { parent.appendChild(b); continue; }
      if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { parent.replaceChild(b, a); continue; }
      if (a.nodeType === 3) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; continue; }
      var j, at = Array.prototype.slice.call(a.attributes);
      for (j = 0; j < at.length; j++) if (at[j].name.indexOf('data-fx') !== 0 && !b.hasAttribute(at[j].name)) a.removeAttribute(at[j].name);
      at = b.attributes;
      for (j = 0; j < at.length; j++) if (a.getAttribute(at[j].name) !== at[j].value) a.setAttribute(at[j].name, at[j].value);
      a.__dc = b.__dc || null;
      if (a.__dc) for (var ev in a.__dc) listen(a, ev);
      morph(a, Array.prototype.slice.call(b.childNodes));
    }
  }

  function Page(props) { this.props = props || {}; this.state = {}; }
  Page.prototype.setState = function (patch, done) {
    var p = typeof patch === 'function' ? patch(this.state || {}, this.props) : patch;
    this.state = Object.assign({}, this.state || {}, p);
    if (this.__render) this.__render();
    if (typeof done === 'function') done();
  };
  Page.prototype.forceUpdate = function () { if (this.__render) this.__render(); };
  

  /* Phones and upright tablets: the navigation folds into a Menu button.
     The data-fx-* names survive a re-render, so an open menu stays open when a filter is clicked. */
  function setMenu(nav, open) {
    if (open) nav.setAttribute('data-fx-open', ''); else nav.removeAttribute('data-fx-open');
    var btn = nav.querySelector('.rkr-menu');
    if (!btn) return;
    btn.setAttribute('aria-expanded', String(!!open));
    var t = btn.querySelector('.rkr-menu__text');
    if (t) t.textContent = open ? 'Close' : 'Menu';
  }
  function wireMenu(nav) {
    var btn = nav.querySelector('.rkr-menu');
    if (btn && !btn.__wired) {
      btn.__wired = true;
      btn.addEventListener('click', function (ev) { ev.stopPropagation(); setMenu(nav, !nav.hasAttribute('data-fx-open')); });
    }
    if (nav.__wired) return;
    nav.__wired = true;
    nav.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a') : null;
      if (a && nav.hasAttribute('data-fx-open')) setMenu(nav, false);
    });
    nav.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' || !nav.hasAttribute('data-fx-open')) return;
      setMenu(nav, false);
      var b = nav.querySelector('.rkr-menu');
      if (b) b.focus();
    });
  }
  function foldNav(nav) {
    if (!nav) return;
    nav.setAttribute('data-fx-fold', '');
    if (!nav.querySelector('.rkr-menu')) {
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'rkr-menu';
      btn.innerHTML = '<span class="rkr-menu__bars" aria-hidden="true"><i></i><i></i><i></i></span><span class="rkr-menu__text">Menu</span>';
      var first = nav.firstElementChild;
      nav.insertBefore(btn, first ? first.nextSibling : null);
    }
    wireMenu(nav);
    setMenu(nav, nav.hasAttribute('data-fx-open'));
  }

  function mount(Component) {
    var tpl = doc.getElementById('page-template'), app = doc.getElementById('app');
    if (!tpl || !app) return;
    var inst = new Component({}), mounted = false;
    inst.state = inst.state || {};
    inst.__render = function () {
      var vals = typeof inst.renderVals === 'function' ? inst.renderVals() : {};
      var out = [], kids = tpl.content.childNodes;
      for (var i = 0; i < kids.length; i++) build(kids[i], vals, out);
      if (!mounted) { for (var k = 0; k < out.length; k++) app.appendChild(out[k]); }
      else morph(app, out);
      try { foldNav(app.querySelector('nav')); } catch (e) { /* the full navigation still shows */ }
    };
    inst.__render();
    mounted = true;
    try { if (typeof inst.componentDidMount === 'function') inst.componentDidMount(); } catch (e) { /* page still usable */ }
    try { enhance(app); } catch (e) { reveal(); }
  }

  /* ------------------------------------------------------------------ */
  /* 2. Color palettes                                                   */
  /* ------------------------------------------------------------------ */
  var KEY = 'rkr-concept-palette-' + SITE.id;
  function stored() { try { return parseInt(localStorage.getItem(KEY), 10); } catch (e) { return NaN; } }
  /* A link such as ?palette=2 opens the site in that color set and keeps it for the other pages. */
  (function () {
    var q = parseInt(params.get('palette'), 10);
    if (PREVIEW || isNaN(q) || q < 0 || q >= SITE.palettes.length) return;
    try { localStorage.setItem(KEY, String(q)); } catch (e) { /* private mode */ }
  })();
  function currentIndex() {
    var q = parseInt(params.get('palette'), 10);
    var i = isNaN(q) ? stored() : q;
    return isNaN(i) || i < 0 || i >= SITE.palettes.length ? 0 : i;
  }
  function applyPalette(i, animate) {
    var p = SITE.palettes[i];
    if (!p) return;
    if (animate && !REDUCED) {
      root.classList.add('rkr-swapping');
      clearTimeout(applyPalette.t);
      applyPalette.t = setTimeout(function () { root.classList.remove('rkr-swapping'); }, 650);
    }
    for (var k in p.vars) root.style.setProperty(k, p.vars[k]);
    root.setAttribute('data-palette', String(i));
    var btns = doc.querySelectorAll('.rkr-bar__sw');
    for (var b = 0; b < btns.length; b++) {
      var on = b === i;
      btns[b].setAttribute('aria-checked', String(on));
      btns[b].tabIndex = on ? 0 : -1;
    }
    var nm = doc.querySelector('.rkr-bar__name');
    if (nm) nm.textContent = p.name;
  }
  function buildBar() {
    if (PREVIEW || !SITE.palettes.length) return;
    var bar = doc.createElement('div');
    bar.className = 'rkr-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Concept preview controls');
    var back = doc.createElement('a');
    back.className = 'rkr-bar__back';
    back.href = '../';
    back.innerHTML = '<span aria-hidden="true">←</span> <span class="rkr-bar__long">All three websites</span><span class="rkr-bar__short">Back</span>';
    var label = doc.createElement('span');
    label.className = 'rkr-bar__label';
    label.id = 'rkr-bar-label';
    label.innerHTML = '<span class="rkr-bar__long">Change the main colors</span><span class="rkr-bar__short">Colors</span>';
    var group = doc.createElement('div');
    group.className = 'rkr-bar__group';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-labelledby', 'rkr-bar-label');
    SITE.palettes.forEach(function (p, i) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'rkr-bar__sw';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', p.name);
      b.title = p.name;
      p.swatch.forEach(function (c) { var d = doc.createElement('span'); d.style.background = c; b.appendChild(d); });
      b.addEventListener('click', function () {
        try { localStorage.setItem(KEY, String(i)); } catch (e) { /* private mode */ }
        applyPalette(i, true);
      });
      group.appendChild(b);
    });
    group.addEventListener('keydown', function (ev) {
      var dir = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
      if (!dir) return;
      ev.preventDefault();
      var n = SITE.palettes.length, next = (currentShown() + dir + n) % n;
      group.children[next].focus();
      group.children[next].click();
    });
    var name = doc.createElement('span');
    name.className = 'rkr-bar__name';
    name.setAttribute('aria-live', 'polite');
    var site = doc.createElement('span');
    site.className = 'rkr-bar__site';
    site.textContent = SITE.name + ' · concept mock-up';
    var prog = doc.createElement('i');
    prog.className = 'rkr-bar__progress';
    prog.setAttribute('aria-hidden', 'true');
    bar.appendChild(back); bar.appendChild(label); bar.appendChild(group); bar.appendChild(name); bar.appendChild(site); bar.appendChild(prog);
    doc.body.insertBefore(bar, doc.body.firstChild);
  }
  function currentShown() { var v = parseInt(root.getAttribute('data-palette'), 10); return isNaN(v) ? 0 : v; }

  /* ------------------------------------------------------------------ */
  /* 3. Motion layer                                                     */
  /* ------------------------------------------------------------------ */
  var CARDS = '.rt,.tm,.lg,.row,.tc,.ti,.pf,.tile,.lt,.pc';
  function reveal() {
    var hidden = doc.querySelectorAll('[data-fx]');
    for (var i = 0; i < hidden.length; i++) hidden[i].removeAttribute('data-fx');
  }
  function enhance(app) {
    if (PREVIEW) return;
    var bar = doc.querySelector('.rkr-bar');
    var barH = bar ? bar.offsetHeight : 0;
    root.style.setProperty('--rkr-bar-h', barH + 'px');

    /* Compact navigation that follows the visitor down the page. */
    var nav = app.querySelector('nav'), sticky = null;
    if (nav) {
      sticky = doc.createElement('div');
      sticky.className = 'rkr-nav';
      sticky.setAttribute('aria-hidden', 'true');
      var wrap = app.firstElementChild;
      if (wrap) { var cs = getComputedStyle(wrap); sticky.style.fontFamily = cs.fontFamily; sticky.style.color = cs.color; }
      var copy = nav.cloneNode(true);
      copy.removeAttribute('data-fx-open');
      var links = copy.querySelectorAll('a,button');
      for (var l = 0; l < links.length; l++) links[l].tabIndex = -1;
      sticky.appendChild(copy);
      wireMenu(copy);
      setMenu(copy, false);
      doc.body.appendChild(sticky);
    }

    /* Back to top. */
    var top = doc.createElement('button');
    top.type = 'button';
    top.className = 'rkr-top';
    top.setAttribute('aria-label', 'Back to top');
    top.innerHTML = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
    top.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: REDUCED ? 'auto' : 'smooth' }); });
    doc.body.appendChild(top);

    var prog = doc.querySelector('.rkr-bar__progress'), ticking = false;
    function onScroll() {
      ticking = false;
      var y = window.scrollY || 0, max = Math.max(1, root.scrollHeight - window.innerHeight);
      if (prog) prog.style.transform = 'scaleX(' + Math.min(1, y / max).toFixed(4) + ')';
      if (sticky && nav) {
        var show = nav.getBoundingClientRect().bottom < barH - 4;
        sticky.classList.toggle('is-on', show);
        sticky.setAttribute('aria-hidden', String(!show));
        var ls = sticky.querySelectorAll('a,button');
        for (var i = 0; i < ls.length; i++) ls[i].tabIndex = show ? 0 : -1;
        if (!show && sticky.firstElementChild && sticky.firstElementChild.hasAttribute('data-fx-open')) setMenu(sticky.firstElementChild, false);
      }
      top.classList.toggle('is-on', y > window.innerHeight * 0.9);
    }
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
    window.addEventListener('resize', function () { barH = bar ? bar.offsetHeight : 0; root.style.setProperty('--rkr-bar-h', barH + 'px'); onScroll(); });
    onScroll();

    if (REDUCED || !('IntersectionObserver' in window)) return;

    /* Full-bleed photos inside a clipped frame get a slow drift. */
    var photos = app.querySelectorAll('img');
    for (var ph = 0; ph < photos.length; ph++) {
      var pcs = getComputedStyle(photos[ph]);
      if (pcs.position !== 'absolute' || pcs.objectFit !== 'cover' || !photos[ph].parentElement) continue;
      if (getComputedStyle(photos[ph].parentElement).overflow.indexOf('hidden') > -1) photos[ph].setAttribute('data-fx-drift', '');
    }

    /* Cards rise in one after another as they scroll into view. */
    var seen = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        seen.unobserve(el);
        el.setAttribute('data-fx', 'in');
        setTimeout(function () { el.removeAttribute('data-fx'); el.style.removeProperty('--fx-i'); }, 1100);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    var cards = app.querySelectorAll(CARDS), vh = window.innerHeight;
    for (var c = 0; c < cards.length; c++) {
      var el = cards[c], r = el.getBoundingClientRect();
      if (r.top < vh * 0.9) continue;                       /* already on screen: leave as is */
      var idx = 0, sib = el;
      while ((sib = sib.previousElementSibling) && idx < 8) idx++;
      el.style.setProperty('--fx-i', String(idx % 6));
      el.setAttribute('data-fx', 'pre');
      seen.observe(el);
    }
    /* Sections fade up where the browser has no scroll-linked animation. */
    if (!(window.CSS && CSS.supports && CSS.supports('animation-timeline: view()'))) {
      var secs = app.querySelectorAll('.rv');
      for (var s = 0; s < secs.length; s++) {
        if (secs[s].getBoundingClientRect().top < vh * 0.9) continue;
        secs[s].setAttribute('data-fx', 'pre');
        seen.observe(secs[s]);
      }
    }
    setTimeout(reveal, 9000);                               /* never leave anything hidden */

    /* Headline figures count up the first time they are seen. */
    var nums = [], all = app.querySelectorAll('div,span,h2,h3,p,strong');
    for (var a = 0; a < all.length; a++) {
      var e = all[a];
      if (e.childElementCount || e.closest('[aria-hidden="true"]')) continue;
      var txt = (e.textContent || '').trim();
      if (!/^\d[\d,]*$/.test(txt)) continue;
      var val = parseInt(txt.replace(/,/g, ''), 10);
      if (!(val > 1) || (txt.length === 4 && txt.indexOf(',') < 0 && val > 1800 && val < 2200)) continue;
      if (parseFloat(getComputedStyle(e).fontSize) < 40) continue;
      nums.push({ el: e, text: txt, val: val, comma: txt.indexOf(',') > -1 });
    }
    if (nums.length) {
      var count = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          count.unobserve(en.target);
          var item = null;
          for (var k = 0; k < nums.length; k++) if (nums[k].el === en.target) item = nums[k];
          if (!item) return;
          var start = null, dur = 1300;
          item.el.style.fontVariantNumeric = 'tabular-nums';
          (function step(ts) {
            if (start === null) start = ts;
            var p = Math.min(1, (ts - start) / dur), eased = 1 - Math.pow(1 - p, 3);
            var now = Math.round(item.val * eased);
            item.el.textContent = p >= 1 ? item.text : (item.comma ? now.toLocaleString('en-US') : String(now));
            if (p < 1) requestAnimationFrame(step);
          })(performance.now());
        });
      }, { threshold: 0.6 });
      nums.forEach(function (n) { count.observe(n.el); });
    }
  }

  /* ------------------------------------------------------------------ */
  buildBar();
  applyPalette(currentIndex(), false);
  /* If a picture fails to load (a dropped connection, say), ask for it again a few times. */
  document.addEventListener('error', function (e) {
    var t = e.target;
    if (!t || t.tagName !== 'IMG') return;
    var n = t.__tries || 0, src = t.getAttribute('src');
    if (!src || n >= 3) return;
    t.__tries = n + 1;
    setTimeout(function () { if (t.getAttribute('src') === src) t.setAttribute('src', src); }, [800, 2500, 6000][n]);
  }, true);
  window.RKR = { Page: Page, mount: mount, applyPalette: applyPalette };
})();
