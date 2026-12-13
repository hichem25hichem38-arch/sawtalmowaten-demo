/* ═══════════════════════════════════════════════════════════════
   الأرشيف المحلي للطلبات المحلولة
   - يبني ملف PDF (صفحات صور) من الطلب: البيانات، الوصف، الحل، الرسائل، الصور.
   - يضغطه gzip ويحفظه في IndexedDB على جهاز المصلحة، فلا يزداد حجم
     قاعدة الخادم بصور ومرفقات الطلبات القديمة.
   - يتيح عرض القائمة وتنزيل الملف أو حذفه من الجهاز.
   ═══════════════════════════════════════════════════════════════ */
(function (window) {
  'use strict';

  var DB_NAME = 'sawt-local-archive';
  var STORE = 'pdfs';
  var PAGE_W = 1240;
  var PAGE_H = 1754;
  var MARGIN = 90;

  var TYPES = {
    environment: 'البيئة', security: 'الأمن', roads: 'الطرقات', electricity_gas: 'الكهرباء والغاز',
    water: 'المياه', health: 'الصحة', education: 'التعليم', transport: 'النقل',
    infrastructure: 'البنية التحتية', other: 'أخرى'
  };

  function fmtDateTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('ar-DZ', { dateStyle: 'medium', timeStyle: 'short' });
    } catch (e) { return String(iso); }
  }

  function fmtSize(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + ' بايت';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' ك.ب';
    return (n / (1024 * 1024)).toFixed(1) + ' م.ب';
  }

  /* ───────── IndexedDB ───────── */
  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error('المتصفح لا يدعم قاعدة البيانات المحلية'));
      var request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('تعذر فتح الأرشيف المحلي')); };
    });
  }

  function withStore(mode, job) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, mode);
        var store = tx.objectStore(STORE);
        var result;
        try { result = job(store); } catch (e) { db.close(); return reject(e); }
        tx.oncomplete = function () {
          db.close();
          var request = result && result.__request ? result.__request : result;
          resolve(request instanceof IDBRequest ? request.result : request);
        };
        tx.onerror = function () { db.close(); reject(tx.error || new Error('تعذر حفظ الأرشيف')); };
      });
    });
  }

  /* ───────── بناء PDF ───────── */
  function bytesFromBase64(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // صفحة واحدة كصورة JPEG عالية الجودة: الرسم على canvas يعرض العربية بشكل صحيح
  function renderPage(complaint, drawExtra) {
    var canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    var y = MARGIN;

    function line(text, size, color, bold) {
      ctx.font = (bold ? '700 ' : '400 ') + size + 'px Cairo, Tajawal, Arial, sans-serif';
      ctx.fillStyle = color || '#1c2833';
      var words = String(text == null ? '' : text).split(/\s+/);
      var current = '';
      var maxWidth = PAGE_W - MARGIN * 2;
      words.forEach(function (word) {
        var candidate = current ? current + ' ' + word : word;
        if (ctx.measureText(candidate).width > maxWidth && current) {
          ctx.fillText(current, PAGE_W - MARGIN, y);
          y += size + 12;
          current = word;
        } else {
          current = candidate;
        }
      });
      if (current) {
        ctx.fillText(current, PAGE_W - MARGIN, y);
        y += size + 12;
      }
      return y;
    }

    function separator() {
      ctx.strokeStyle = '#d5d8dc';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(MARGIN, y);
      ctx.lineTo(PAGE_W - MARGIN, y);
      ctx.stroke();
      y += 26;
    }

    ctx.direction = 'ltr';
    ctx.textAlign = 'center';
    ctx.font = '800 34px Cairo, Tajawal, Arial, sans-serif';
    ctx.fillStyle = '#1A5276';
    ctx.fillText('المصلحة — صوت المواطن', PAGE_W / 2, y);
    y += 60;
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';

    if (!drawExtra) {
      line('أرشيف الطلب ' + (complaint.referenceNo || complaint.id), 30, '#1A5276', true);
      y += 4;
      line('الحالة: ' + (complaint.status === 'resolved' ? 'محلولة' : complaint.status === 'archived' ? 'مؤرشفة' : complaint.status), 24, '#566573');
      separator();
      line('النوع: ' + (TYPES[complaint.type] || complaint.type || '—'), 24);
      line('المصلحة: ' + (complaint.department || '—'), 24);
      line('الحي / العنوان: ' + (complaint.location || '—'), 24);
      line('تاريخ الإيداع: ' + fmtDateTime(complaint.createdAt), 24);
      line('تاريخ الحل: ' + fmtDateTime(complaint.resolvedAt), 24);
      var citizen = complaint.citizenData || {};
      line('المواطن: ' + (citizen.fullName || '—') + (citizen.phone ? ' — ' + citizen.phone : ''), 24);
      y += 10;
      separator();
      line('وصف المشكلة', 26, '#1A5276', true);
      line(complaint.description || '—', 24);
      y += 10;

      if (complaint.solution) {
        separator();
        line('حل المصلحة', 26, '#1A5276', true);
        line(complaint.solution.note || '—', 24);
        line('أنجزه: ' + (complaint.solution.byName || '—') + ' — ' + fmtDateTime(complaint.solution.at), 22, '#566573');
        y += 10;
      }
      if (complaint.solutionApproval || complaint.mayorNote) {
        separator();
        line('رد مدير المصلحة', 26, '#1A5276', true);
        var approval = complaint.solutionApproval === 'approved' ? 'معتمد ✅'
          : complaint.solutionApproval === 'redo' ? 'أُعيد إلى المصلحة للتصحيح'
            : complaint.solutionApproval === 'pending' ? 'بانتظار المصادقة' : '—';
        line(approval + (complaint.approvedAt ? ' — ' + fmtDateTime(complaint.approvedAt) : ''), 24);
        if (complaint.mayorNote) line(complaint.mayorNote, 24);
      }
      if (complaint.rejectedReason) {
        separator();
        line('سبب الرفض', 26, '#C0392B', true);
        line(complaint.rejectedReason, 24);
      }
      if (Array.isArray(complaint.comments) && complaint.comments.length) {
        separator();
        line('الرسائل (' + complaint.comments.length + ')', 26, '#1A5276', true);
        complaint.comments.forEach(function (msg) {
          line('• ' + (msg.userName || 'مستخدم') + ': ' + (msg.text || ''), 22);
          line('   ' + fmtDateTime(msg.createdAt), 18, '#566573');
        });
      }

    } else {
      drawExtra(ctx, y, line, separator);
    }

    ctx.fillStyle = '#8a94a6';
    ctx.font = '18px Cairo, Arial, sans-serif';
    ctx.direction = 'ltr';
    ctx.textAlign = 'center';
    ctx.fillText('أُنشئ في ' + fmtDateTime(new Date().toISOString()) + ' — أرشيف محلي', PAGE_W / 2, PAGE_H - 60);
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  function loadImage(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  // صفحة صورة مرفقة: الصورة كاملة مع تسمية أسفلها
  function renderImagePage(img, caption) {
    var canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    var maxW = PAGE_W - MARGIN * 2;
    var maxH = PAGE_H - MARGIN * 2 - 80;
    var scale = Math.min(maxW / img.width, maxH / img.height, 1);
    var w = Math.round(img.width * scale);
    var h = Math.round(img.height * scale);
    ctx.drawImage(img, Math.round((PAGE_W - w) / 2), MARGIN, w, h);
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#566573';
    ctx.font = '22px Cairo, Arial, sans-serif';
    ctx.fillText(String(caption || ''), PAGE_W / 2, MARGIN + h + 30);
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  function buildPdf(complaint) {
    var pages = [renderPage(complaint, null)];
    var sources = [];
    (complaint.attachments || []).forEach(function (att, index) {
      if (att && (att.dataUrl || att.url)) {
        sources.push({ src: att.dataUrl || att.url, caption: 'مرفق الطلب ' + (index + 1) });
      }
    });
    if (complaint.resolutionPhoto) sources.push({ src: complaint.resolutionPhoto, caption: 'صورة حل المشكلة' });
    if (complaint.solution && complaint.solution.photo) {
      sources.push({ src: complaint.solution.photo, caption: 'صورة الحل' });
    }
    var chain = Promise.resolve();
    sources.slice(0, 6).forEach(function (item) {
      chain = chain.then(function () {
        return loadImage(item.src).then(function (img) {
          if (img) pages.push(renderImagePage(img, item.caption));
        });
      });
    });
    return chain.then(function () { return pages; });
  }

  // يجمّع صور الصفحات في ملف PDF بسيط (DCTDecode)
  function assemblePdf(jpegs) {
    var parts = [];
    var length = 0;
    function push(bytes) {
      var chunk = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
      parts.push(chunk);
      length += chunk.length;
    }
    function text(value) { push(new TextEncoder().encode(value)); }

    var pageWidth = 595;
    var pageHeight = 842;
    var objectCount = 2 + jpegs.length * 3;
    var offsets = new Array(objectCount + 1).fill(0);

    function beginObject(number) {
      offsets[number] = length;
      text(number + ' 0 obj\n');
    }

    var kids = [];
    for (var i = 0; i < jpegs.length; i++) kids.push((3 + i * 3) + ' 0 R');

    text('%PDF-1.4\n');
    beginObject(1);
    text('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    beginObject(2);
    text('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + jpegs.length + ' >>\nendobj\n');

    jpegs.forEach(function (dataUrl, index) {
      var pageNum = 3 + index * 3;
      var imageNum = pageNum + 1;
      var contentNum = pageNum + 2;
      var base64 = String(dataUrl).split(',')[1] || '';
      var jpeg = bytesFromBase64(base64);
      var content = 'q ' + pageWidth + ' 0 0 ' + pageHeight + ' 0 0 cm /Im0 Do Q';

      beginObject(pageNum);
      text('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageWidth + ' ' + pageHeight + '] ' +
        '/Resources << /XObject << /Im0 ' + imageNum + ' 0 R >> >> /Contents ' + contentNum + ' 0 R >>\nendobj\n');

      beginObject(imageNum);
      text('<< /Type /XObject /Subtype /Image /Width ' + PAGE_W + ' /Height ' + PAGE_H +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>\nstream\n');
      push(jpeg);
      text('\nendstream\nendobj\n');

      beginObject(contentNum);
      text('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream\nendobj\n');
    });

    var xrefOffset = length;
    text('xref\n0 ' + (objectCount + 1) + '\n');
    text('0000000000 65535 f \n');
    for (var n = 1; n <= objectCount; n++) {
      text(String(offsets[n]).padStart(10, '0') + ' 00000 n \n');
    }
    text('trailer\n<< /Size ' + (objectCount + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF\n');

    var out = new Uint8Array(length);
    var cursor = 0;
    parts.forEach(function (part) { out.set(part, cursor); cursor += part.length; });
    return new Blob([out], { type: 'application/pdf' });
  }

  /* ───────── الضغط والحفظ ───────── */
  function gzip(blob) {
    if (!window.CompressionStream) {
      return blob.arrayBuffer().then(function (buffer) {
        return { data: buffer, compressed: false };
      });
    }
    var stream = blob.stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function (buffer) {
      return { data: buffer, compressed: true };
    });
  }

  function savePdf(pages, meta) {
    var pdf = assemblePdf(pages);
    var originalSize = pdf.size;
    return gzip(pdf).then(function (packed) {
      var doc = {
        id: meta.id,
        complaintId: meta.complaintId,
        referenceNo: meta.referenceNo,
        citizenName: meta.citizenName,
        description: meta.description,
        createdAt: new Date().toISOString(),
        compressed: packed.compressed,
        originalSize: originalSize,
        storedSize: packed.data.byteLength,
        data: packed.data
      };
      return withStore('readwrite', function (store) {
        var request = store.put(doc);
        request.__request = request;
        return request;
      }).then(function () { return doc; });
    });
  }

  function archive(complaint) {
    if (!complaint || !complaint.id) return Promise.reject(new Error('لا يوجد طلب للأرشفة'));
    return buildPdf(complaint).then(function (pages) {
      return savePdf(pages, {
        id: 'arc-' + complaint.id,
        complaintId: complaint.id,
        referenceNo: complaint.referenceNo || complaint.id,
        citizenName: (complaint.citizenData && complaint.citizenData.fullName) || '',
        description: String(complaint.description || '').slice(0, 200)
      });
    });
  }

  // ملف واحد يضم عدة طلبات (الدفعة القديمة التي ستُحذف من الخادم):
  // صفحة تفاصيل لكل طلب ثم صفحات صوره المرفقة، بحد أعلى للصور كي لا يتضخم الملف
  function archiveBatch(list) {
    var items = (Array.isArray(list) ? list : []).filter(function (c) { return c && c.id; });
    if (!items.length) return Promise.reject(new Error('لا توجد طلبات للأرشفة'));
    var pages = [];
    var chain = Promise.resolve();
    items.forEach(function (complaint) {
      chain = chain.then(function () {
        var ref = complaint.referenceNo || complaint.id;
        pages.push(renderPage(complaint, null));
        var sources = [];
        (complaint.attachments || []).forEach(function (att, index) {
          if (att && (att.dataUrl || att.url)) {
            sources.push({ src: att.dataUrl || att.url, caption: 'مرفق ' + ref + ' — ' + (index + 1) });
          }
        });
        if (complaint.resolutionPhoto) sources.push({ src: complaint.resolutionPhoto, caption: 'صورة الحل — ' + ref });
        if (complaint.solution && complaint.solution.photo) sources.push({ src: complaint.solution.photo, caption: 'صورة الحل — ' + ref });
        var step = Promise.resolve();
        sources.slice(0, 4).forEach(function (item) {
          step = step.then(function () {
            return loadImage(item.src).then(function (img) {
              if (img) pages.push(renderImagePage(img, item.caption));
            });
          });
        });
        return step;
      });
    });
    return chain.then(function () {
      var refs = items.map(function (c) { return c.referenceNo || c.id; });
      return savePdf(pages, {
        id: 'batch-' + Date.now(),
        complaintId: null,
        referenceNo: 'دفعة ' + items.length + ' طلبًا',
        citizenName: items.slice(0, 3).map(function (c) {
          return (c.citizenData && c.citizenData.fullName) || '';
        }).filter(Boolean).join('، '),
        description: refs.join(' · ').slice(0, 200)
      });
    });
  }

  function list() {
          return withStore('readonly', function (store) {
        var request = store.getAll();
        request.__request = request;
        return request;
      }).then(function (rows) {
      return (rows || []).sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      }).map(function (row) {
        return {
          id: row.id,
          complaintId: row.complaintId,
          referenceNo: row.referenceNo,
          citizenName: row.citizenName,
          createdAt: row.createdAt,
          compressed: row.compressed,
          originalSize: row.originalSize,
          storedSize: row.storedSize
        };
      });
    });
  }

  function download(id) {
    return withStore('readonly', function (store) {
      var request = store.get(id);
      request.__request = request;
      return request;
    }).then(function (row) {
      if (!row) throw new Error('الملف غير موجود في الأرشيف المحلي');
      var buffer = row.data;
      var decompress = row.compressed && window.DecompressionStream
        ? new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
        : Promise.resolve(buffer);
      return decompress.then(function (raw) {
        var url = URL.createObjectURL(new Blob([raw], { type: 'application/pdf' }));
        var link = document.createElement('a');
        link.href = url;
        link.download = 'archive-' + (row.referenceNo || row.complaintId) + '.pdf';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      });
    });
  }

  function remove(id) {
    return withStore('readwrite', function (store) {
      var request = store.delete(id);
      request.__request = request;
      return request;
    });
  }

  window.LocalArchive = {
    archive: archive,
    archiveBatch: archiveBatch,
    list: list,
    download: download,
    remove: remove,
    fmtSize: fmtSize,
    isSupported: !!window.indexedDB
  };
})(window);
