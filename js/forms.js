// ══════════════════════════════════════════
// EgeSüt — forms.js
// Tüm form submit fonksiyonları.
// Karmaşık işlemler → rpc() (stored procedure)
// Basit işlemler → write() (offline-first)
// yazIslemLog() KALDIRILDI → DB trigger yapıyor
// ══════════════════════════════════════════

/* global
   _curTaskDet, _curToh, _curHst, _curBildirimTab,
   _editMode, _semptomSecili, _hdeSmptSecili,
   _ilacCache, _drugsCache, _hdiIlacCache,
   _customHekimler, _customSperma, _disFreq,
   HEKIMLER, VARSAYILAN_HEKIM,
   HASTALIK_LISTESI, HASTALIK_KAT, LOKASYON_KAT, SEMPTOM_KAT, SEMPTOM_GENEL,
   getState, setState,
   g, v, cl, dAgo, dFwd, fmtTarih, toast, openM, closeM, trLower,
   db, rpc, pullTables, renderSafe, renderFromLocal,
   idbGetAll, getData, write,
   loadDrugsCache, loadStock, loadDash, loadTasks, loadUreme, loadGecmis,
   loadBildirimler, loadStokPanel, openDet, closeDet, openStokPanel,
   openAnimalEdit, closeAnimalEdit, getDisplayKupe, yasHesapla, loadIrkDropdown,
   erkekKupeUygunMu, hayvanByKupeRef
*/

// ── KÜPE ÇAKIŞMA KONTROLÜ (blur) ────────────
// Küpe uyarıları üç durumlu (spec 2026-09-01 K1/K2):
//   1) aktif çakışma  → ⚠️ engel (submit durdurur, soft YOK)
//   2) geçmiş kullanım → ℹ️ bilgi (dataset.soft=1 — engel değil, recycle mümkün)
//   3) temiz          → uyarı temizlenir
// Uyarı elementinde kalan metin + soft bayrağı submit'lerde _kupeUyarisi ile okunur.
/**
 * Verilen elemanın metin içeriğinin var olup olmadığını ve soft verisinin '1' olup olmadığını kontrol eder.
 * @param {HTMLElement} el Kontrol edilecek HTML elemanı.
 * @returns {boolean} Elemanın textContent özelliği tanımlı ve dataset.soft değeri '1' değilse true döndürür.
 */
const _kupeUyarisi = el => el?.textContent && el.dataset.soft !== '1';

/**
 * Verilen alanın (devlet küpesi veya hayvan küpesi) geçerliliğini kontrol eder,
 * uyarı mesajını ilgili elemana yazar ve durum bilgisini (soft) günceller.
 * @param {string} alan Kontrol edilecek alan adı (örn: 'a-kupe', 'a-devlet').
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 * @rpc kupe_musait_mi
 */
async function _kupeKontrolEt(alan) {
  const deger = v(alan).trim();
  const warnId = alan + '-warn';
  const warnEl = g(warnId);
  if (!warnEl) return;
  if (!deger) { warnEl.textContent = ''; delete warnEl.dataset.soft; return; }

  const modal  = g('m-animal');
  const editId = modal?.dataset.editId || null;
  // Devlet küpesi GLOBAL teklik (TURKVET, K2) → mesajı ayrı; işletme küpesi
  // (a-kupe/b-kupe) aktif-filtreli → mesajda "aktif hayvan" nitelendirmesi
  const cayismaMesaji = alan === 'a-devlet'
    ? '⚠️ Bu devlet küpesi zaten kayıtlı'
    : '⚠️ Bu küpe zaten kayıtlı (aktif hayvan)';
  try {
    const params = {
      // b-kupe (doğum formu yavru küpesi) da İŞLETME küpesidir
      p_kupe_no:     (alan === 'a-kupe' || alan === 'b-kupe') ? deger : null,
      p_devlet_kupe: alan === 'a-devlet'  ? deger : null,
    };
    if (editId) params.p_hayvan_id = editId;
    const res = await db.rpc('kupe_musait_mi', params);
    // Stale-response guard (openDet'in _detOpenId idiomu): await sırasında alan
    // değiştiyse bu sonucu YAZMA — yeni blur kontrolü zaten yolda
    if (v(alan).trim() !== deger) return;
    if (res.data && res.data.musait === false) {
      warnEl.textContent = cayismaMesaji;
      delete warnEl.dataset.soft;
    } else if (res.data && res.data.kupe_gecmis_id) {
      warnEl.textContent = `ℹ️ Bu numara geçmişte kullanılmış (${res.data.kupe_gecmis_durum || 'çıkmış'}) — yeniden kullanılabilir`;
      warnEl.dataset.soft = '1';
    } else {
      warnEl.textContent = '';
      delete warnEl.dataset.soft;
    }
  } catch (_) {
    // Fail-aware (test-rapor #1): kontrol hatası sessizce 'müsait' SAYILMAZ.
    // Önceki gerçek uyarı korunur; boşsa yumuşak not (soft) düşülür — submit'i
    // engellemez, kullanıcı durumu GÖRÜR; gerekirse alanı düzenleyip tekrar tetikler.
    if (v(alan).trim() === deger && !warnEl.textContent) {
      warnEl.textContent = '⏳ Küpe kontrolü yapılamadı — kayıtta teyit edilir';
      warnEl.dataset.soft = '1';
    }
  }
}

// ── YENİ HAYVAN ─────────────────────────────
/**
 * İnternet bağlantısı, küpe çakışmaları ve form geçerliliği kontrollerini yapar;
 * hayvan kaydı (ekleme) veya güncelleme işlemi gerçekleştirir, UI'yi temizler ve tabloyu yeniler.
 * @param {HTMLElement} btn Kayıt butonu referansı (opsiyonel).
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda void döner.
 * @rpc hayvan_ekle, hayvan_genc_anne_isaretle, hayvan_guncelle
 * @tablo hayvanlar (tazeleme)
 */
async function submitAnimal(btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }

  // Küpe çakışma uyarısı varsa durdur (soft not hariç — kontrol hatası/geçmiş kullanım engel değil)
  if (_kupeUyarisi(g('a-devlet-warn')) || _kupeUyarisi(g('a-kupe-warn'))) {
    toast('⚠️ Küpe çakışması var — formu kontrol edin', true); return;
  }

  const modal   = g('m-animal');
  const editId  = modal?.dataset.editId || null;
  const devlet  = v('a-devlet').trim();
  const kupe    = v('a-kupe').trim();
  const irk     = getIrkValue();

  if (!editId && !devlet && !kupe) { toast('Devlet küpesi veya işletme küpesi girin', true); return; }
  const _grup = v('a-grup');
  const _dt   = v('a-dt');
  if (_dt) {
    const _yasGun = Math.floor((Date.now() - new Date(_dt)) / 86400000);
    if (_yasGun < 0) { toast('⚠️ Doğum tarihi ileri tarih olamaz', true); return; }
    if (_grup === 'Süt İçen Buzağı' && _yasGun > 180) {
      toast('⚠️ 6 aylıktan büyük hayvan "Süt İçen Buzağı" grubuna eklenemez', true); return;
    }
    if ((_grup === 'Süt İçen Buzağı' || _grup === 'Sütten Kesilmiş Buzağı') && _yasGun > 365) {
      toast('⚠️ 12 aylıktan büyük hayvan buzağı grubuna eklenemez', true); return;
    }
  }
  // K5 (manuel kayıt): erkek + sayısal + 500-599 dışı → UYARI (engel değil, doğum formundaki sert engel gibi DEĞİL)
  if (!erkekKupeUygunMu(kupe, v('a-cinsiyet'))) {
    toast('⚠️ Erkek hayvan küpesi için 500-599 aralığı önerilir');
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }

  try {
    if (editId) {
      // GÜNCELLEME MODU
      await rpc('hayvan_guncelle', {
        p_id:             editId,
        p_kupe_no:        kupe || null,
        p_devlet_kupe:    devlet || null,
        p_irk:            irk || null,
        p_cinsiyet:       v('a-cinsiyet') || null,
        p_dogum_tarihi:   v('a-dt') || null,
        p_grup:           v('a-grup') || null,
        p_padok_id:       v('a-padok') || null,
        p_dogum_kg:       Number.parseFloat(v('a-dkg')) || null,
        p_canli_agirlik:  Number.parseFloat(v('a-agirlik')) || null,
        p_boy:            Number.parseFloat(v('a-boy')) || null,
        p_renk:           v('a-renk') || null,
        p_ayirici_ozellik: v('a-ozellik') || null,
        p_kisir:          document.getElementById('a-kisir')?.checked === true || (document.getElementById('a-kisir')?.checked === false ? false : null),
      });
      // Genç anne statüsü — sadece belirsiz hayvanlarda gösterilir (wrap görünürse uygula)
      const gaEl=document.getElementById('a-genc-anne');
      const gaWrap=document.getElementById('a-genc-anne-wrap');
      if (gaWrap && gaWrap.style.display!=='none' && gaEl) {
        const gv = gaEl.value==='' ? null : (gaEl.value==='true');
        try { await rpc('hayvan_genc_anne_isaretle', { p_hayvan_id: editId, p_genc_anne: gv }); }
        catch(e){ console.warn('genc_anne:', e.message); }
      }
      toast(`✅ ${devlet || kupe} güncellendi`);
      closeAnimalEdit();
      await pullTables(['hayvanlar']);
      await renderFromLocal();
      openDet(editId, _detAcik()); // kart-tazeleme T3: kart zaten açıksa yerinde tazele (keepTab), kapalıysa ilk açış
    } else {
      // EKLEME MODU
      // UI Telemetry: hayvan ekle submit
      uiLog('action', 'hayvan_ekle_submit', { kupe_no: kupe || devlet, grup: v('a-grup') });

      const data = await rpc('hayvan_ekle', {
        p_kupe_no:        kupe || null,
        p_devlet_kupe:    devlet || null,
        p_irk:            irk || null,
        p_cinsiyet:       v('a-cinsiyet') || null,
        p_dogum_tarihi:   v('a-dt') || null,
        p_grup:           v('a-grup') || 'Genel',
        p_padok_id:       v('a-padok') || null,
        p_dogum_kg:       Number.parseFloat(v('a-dkg')) || null,
        p_canli_agirlik:  Number.parseFloat(v('a-agirlik')) || null,
        p_boy:            Number.parseFloat(v('a-boy')) || null,
        p_renk:           v('a-renk') || null,
        p_ayirici_ozellik: v('a-ozellik') || null,
      });
      toast(`✅ ${devlet || kupe} eklendi`);
      closeM('m-animal');
      ['a-devlet','a-kupe','a-irk-txt','a-dt','a-dkg','a-agirlik','a-boy','a-renk','a-ozellik'].forEach(cl);
      const cins = g('a-cinsiyet'); if (cins) cins.value = '';
      const sel  = g('a-irk-sel');  if (sel)  sel.value  = '';
      await pullTables(['hayvanlar']);
      await Promise.all([renderFromLocal(), loadIrkDropdown()]);
    }
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = editId ? '💾 Güncelle' : 'Kaydet'; } }
}

// ── DOĞUM ────────────────────────────────────
/**
 * Doğum kaydı formunu doğrulayarak (anne, tarih, küpe, cins, ağırlık vb. kontrolleri yaparak)
 * sunucuya gönderir, başarılı olursa kaydı yapar, ikiz durumu varsa bildirir, formu sıfırlar
 * ve ilgili tabloları günceller. Hata durumunda kullanıcıya hata mesajı gösterir.
 * @param {HTMLElement} btn Kayıt butonu (disabled ve metin güncellemesi için).
 * @returns {Promise<void>} Doğum kaydı işlemi tamamlandığında veya hata oluştuğunda çözülen Promise.
 * @rpc dogum_kaydet
 * @tablo dogum (tazeleme), gorev_log (tazeleme), hayvanlar (tazeleme), tohumlama (tazeleme)
 */
async function submitBirth(btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }

  // Küpe çakışma uyarısı varsa durdur (soft not hariç — b-kupe blur ön kontrolü)
  if (_kupeUyarisi(g('b-kupe-warn'))) {
    toast('⚠️ Küpe çakışması var — formu kontrol edin', true); return;
  }
  const anneId = v('b-anne');
  const tarih  = v('b-tarih');
  const kupe   = v('b-kupe').trim();
  const cins   = v('b-cins');
  const tip    = v('b-tip');
  const kg     = Number.parseFloat(g('b-dogum-kg')?.value || '') || null;
  if (kg !== null && kg < 0) { toast('⚠️ Doğum ağırlığı negatif olamaz', true); return; }
  const baba   = v('b-baba') || v('b-baba-text') || null;
  if (!anneId) { toast('Anne seçilmedi — Gebelerden Seç veya Manuel Gir', true); return; }
  if (!tarih || !kupe) { toast('Doğum Tarihi ve Yavru Küpe zorunlu', true); return; }
  if (tarih > bugun()) { toast('Doğum tarihi ileri tarih olamaz', true); return; }
  // K5: erkek buzağı sayısal küpesi 500-599 aralığında olmalı (dogum_kaydet RPC de zorlar)
  if (!erkekKupeUygunMu(kupe, cins)) {
    toast('⚠️ Erkek buzağı küpesi 500-599 aralığında olmalı', true); return;
  }

  const anne = hayvanByKupeRef(anneId); // K7: küpe eşleşmesinde aktif önce
  if (!anne) { toast(`⚠️ Anne "${anneId}" sürüde bulunamadı`, true); return; }

  // UI Telemetry: doğum submit
  uiLog('action', 'dogum_submit', { anne_id: anne.id, tarih, kupe });

  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const data = await rpc('dogum_kaydet', {
      p_anne_id:  anne.id,
      p_tarih:    tarih,
      p_kupe:     kupe,
      p_cins:     cins,
      p_tip:      tip,
      p_kg:       kg,
      p_baba:     baba,
      p_hekim_id: v('b-hekim') || null,
    });

    if (data?.coklu_dogum) {
      toast(`✅ İkiz kaydedildi — ${kupe} bu doğuma ${data.yavru_sirasi}. yavru olarak eklendi (${data.gorev_sayisi ?? 0} görev)`);
    } else {
      toast(`✅ Doğum kaydedildi — ${kupe} sürüye eklendi, ${data?.gorev_sayisi ?? 0} görev oluşturuldu`);
    }
    closeM('m-birth');

    // Formu sıfırla
    const anneEl = g('b-anne'); if (anneEl) anneEl.value = '';
    const anneCard = g('anne-secili-card'); if (anneCard) anneCard.style.display = 'none';
    const gebeBtn = g('btn-gebe-sec'); if (gebeBtn) gebeBtn.style.display = '';
    const anneManual = g('b-anne-manual'); if (anneManual) anneManual.style.display = 'none';
    ['b-kupe','b-dogum-kg','b-baba','b-baba-text'].forEach(id => { const el = g(id); if (el) el.value = ''; });
    const babaAuto = g('b-baba-auto'); if (babaAuto) babaAuto.style.display = 'none';
    const babaText = g('b-baba-text'); if (babaText) babaText.style.display = 'none';
    // Küpe kalıntısı: blur uyarısı + soft bayrak + öneri chip listesi (closeM de yapar — belt & braces)
    const kupeWarn = g('b-kupe-warn'); if (kupeWarn) { kupeWarn.textContent = ''; delete kupeWarn.dataset.soft; }
    const kupeOner = g('b-kupe-oner-list'); if (kupeOner) kupeOner.style.display = 'none';

    if (window.__ileriGebeListesi) {
      window.__ileriGebeListesi = window.__ileriGebeListesi.filter(h => h.hayvan_id !== anne.id);
    }
    pullTables(['hayvanlar','dogum','gorev_log','tohumlama']).then(renderSafe).catch(console.warn);
  } catch (e) {
    toast('❌ Doğum kaydedilemedi: ' + getUserMessage(e), true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = '🐄 Kaydet + Protokol Görevleri'; } }
}

// ── EK UYGULAMA (tohumlama modalı) ──────────
let _ekUygulamalar = [];
let _ekSeciliTur = null;

/**
 * Seçilen ek türünü ayarlar, ilgili çipi aktif hale getirir ve stok satırını görünür kılıp o tür için stok yüklemesini başlatır.
 * @param {HTMLElement} btn - Tıklanan ek çip butonu; `dataset.tur` özelliğinden seçilen tür alınır.
 * @returns {void} Döndürülen değer yok.
 */
function ekChipSec(btn) {
  _ekSeciliTur = btn.dataset.tur;
  document.querySelectorAll('#ek-chip-row .ek-chip').forEach(b => b.classList.remove('aktif'));
  btn.classList.add('aktif');
  document.getElementById('ek-stok-row').style.display = 'flex';
  _ekStokYukle(_ekSeciliTur);
}

/**
 * IndexedDB'deki stok kayıtlarını türe göre filtreleyip 'ek-stok-sel' seçim listesini doldurur.
 * @param {string} tur - Stok kayıtlarını filtrelemek için kullanılan tür adı (ör. 'GnRH', 'PG', 'E Vitamini').
 * @returns {Promise<void>} Seçim listesi doldurulduğunda tamamlanan promise.
 */
async function _ekStokYukle(tur) {
  const tum = await idbGetAll('stok');
  const sel = document.getElementById('ek-stok-sel');
  const esTablo = {
    'GnRH':       ['Diğer İlaç', 'Diger Ilac', 'Hormon'],
    'PG':         ['Diğer İlaç', 'Diger Ilac', 'Hormon'],
    'E Vitamini': ['Vitamin'],
    'B12':        ['Vitamin'],
    'Selenium':   ['Vitamin', 'Diğer İlaç', 'Diger Ilac'],
    'Diğer':      null
  };
  const kategoriler = esTablo[tur] || null;
  const filtreli = kategoriler
    ? tum.filter(s => kategoriler.some(k => (s.kategori||'').toLowerCase().includes(k.toLowerCase())))
    : tum;
  sel.innerHTML = '<option value="">Stoktan seç…</option>' +
    filtreli.map(s => `<option value="${s.id}" data-ad="${esc(s.urun_adi)}" data-birim="${s.birim||'adet'}">${esc(s.urun_adi)} (${s.miktar||0} ${s.birim||'adet'})</option>`).join('');
}

/**
 * Ek stok seçimli uygulama ekleme formundaki bilgileri alarak
 * seçili uygulama türüne göre yeni bir uygulama kaydı oluşturur,
 * bu kaydı içeren listeye ekler, formu temizler ve seçili türü sıfırlar.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function ekUygulamaEkle() {
  const sel = document.getElementById('ek-stok-sel');
  const doz = parseFloat(document.getElementById('ek-doz').value) || 0;
  const yol = document.getElementById('ek-yol').value;
  const stokId = sel.value;
  const stokAd = sel.options[sel.selectedIndex]?.dataset?.ad || '';
  const birim = sel.options[sel.selectedIndex]?.dataset?.birim || 'ml';

  if (!_ekSeciliTur) { toast('Uygulama türü seçin', true); return; }
  if (doz <= 0) { toast('Doz girin', true); return; }

  _ekUygulamalar.push({ tur: _ekSeciliTur, stok_id: stokId, stok_ad: stokAd, doz, birim, yol });
  _ekListeGoster();

  document.getElementById('ek-doz').value = '';
  document.querySelectorAll('#ek-chip-row .ek-chip').forEach(b => b.classList.remove('aktif'));
  document.getElementById('ek-stok-row').style.display = 'none';
  _ekSeciliTur = null;
}

/**
 * Verilen indeksdeki ek uygulamayı listeden kaldırır ve listeyi günceller.
 * @param {number} idx Silinecek ek uygulamanın listedeki indeks numarası.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function ekUygulama_sil(idx) {
  _ekUygulamalar.splice(idx, 1);
  _ekListeGoster();
}

/**
 * Ek liste elemanlarını (uygulamaları) DOM'a render eder.
 * Eğer _ekUygulamalar dizisi boşsa, 'ek-liste' elemanını gizler;
 * değilse elemanı görünür yapar ve her uygulama için bir satır oluşturur.
 * Her satırda uygulama türü, stok adı (varsa), doz, birim ve yol bilgisi gösterilir.
 * Ayrıca her satırın sonunda uygulamayı silmek için bir buton bulunur.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function _ekListeGoster() {
  const el = document.getElementById('ek-liste');
  if (!_ekUygulamalar.length) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  el.innerHTML = _ekUygulamalar.map((u, i) =>
    `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid var(--card3);font-size:.75rem">
      <span><b>${esc(u.tur)}</b> ${u.stok_ad ? '– ' + esc(u.stok_ad) : ''} · ${u.doz} ${u.birim} · ${u.yol}</span>
      <button type="button" onclick="ekUygulama_sil(${i})" style="background:none;border:none;color:var(--red2);cursor:pointer;font-size:.85rem">🗑</button>
    </div>`
  ).join('');
}

// ── TOHUMLAMA ────────────────────────────────
/**
 * Tohumlama formunu doğrular ve RPC üzerinden tohumlama kaydını oluşturur; VWP ihlali durumunda kullanıcıya override onayı sorar, senkronizasyon vakası kapanış özeti ve başarı bildirimi gösterir, formu temizleyip ilgili tabloları yeniden çeker.
 * @param {HTMLElement|null} btn - Submit butonu; işlem sırasında devre dışı bırakılır ve metni güncellenir, yoksa bu işlemler atlanır.
 * @returns {Promise<void>} Kayıt işleminin tamamlanmasını bekleyen promise; değer döndürmez.
 * @rpc planli_tohumlama_kaydet, tohumlama_kaydet (koşullu)
 * @tablo cases (tazeleme), gorev_log (tazeleme), hayvanlar (tazeleme), islem_log (tazeleme), stok_hareket (tazeleme), stok (tazeleme), tohumlama (tazeleme), treatment_day_uygulamalar (tazeleme), treatment_days (tazeleme)
 */
async function submitInsem(btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const hid    = v('i-hid');
  const tarih  = v('i-tarih');
  const sperma = v('i-sperma');
  if (!hid || !tarih || !sperma) { toast('Küpe, Tarih ve Sperma zorunlu', true); return; }
  if (tarih > bugun()) { toast('Tohumlama tarihi ileri tarih olamaz', true); return; }

  const hayvan = hayvanByKupeRef(hid); // K7: küpe eşleşmesinde aktif önce
  if (!hayvan) { toast(`⚠️ "${hid}" sürüde kayıtlı değil`, true); return; }

  // UI Telemetry: tohumlama submit
  uiLog('action', 'tohumlama_submit', { hayvan_id: hayvan.id, tarih });

  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const planliGorevId=globalThis._planliTohumlamaGorevId||null;
    const result = await rpc(planliGorevId?'planli_tohumlama_kaydet':'tohumlama_kaydet', {
      ...(planliGorevId?{p_gorev_id:planliGorevId}:{}),
      p_hayvan_id:      hayvan.id,
      p_tarih:          tarih,
      p_sperma:         sperma,
      p_hekim_id:       v('i-hekim') || null,
      p_ek_uygulamalar: _ekUygulamalar,
      p_vwp_override:   globalThis._vwpOverride || false,
    });
    globalThis._vwpOverride = false;
    globalThis._planliTohumlamaGorevId = null;
    // P9: tohumlama senkronizasyon vakasını kapattıysa additive özet (tek alert)
    // D19: ölü 'kapatilan_ovsyncler' fallback'i silindi; özete iptal-görev sayısı eklendi
    const kapatilan = result?.kapatilan_senkronizasyon_vakalari || [];
    const _ozet = _vakaKapanisOzeti(kapatilan, result?.otomatik_bos_sayisi);
    if (_ozet) toast(_ozet);

    toast('✅ Tohumlama kaydedildi + 2 kontrol görevi oluşturuldu');

    // Sorun toggle açıksa bottom sheet aç
    if (globalThis._insemSorunVar) {
      const tohId = result?.tohumlama_id || null;
      const kizId = globalThis._insemKizginlikId || null;
      closeM('m-insem');
      setTimeout(() => sorunBottomSheet(tohId, kizId), 200);
    } else {
      closeM('m-insem');
      globalThis._insemSorunVar = false;
      globalThis._insemKizginlikId = null;
    }
    cl('i-hid'); cl('i-sperma');
    _ekUygulamalar = [];
    _ekListeGoster();
    checkSpermaUyari();
    pullTables(['tohumlama','gorev_log','hayvanlar','islem_log','cases','treatment_days','treatment_day_uygulamalar','stok','stok_hareket']).then(() => {
      renderSafe();
      if (typeof updateKizginlikAlert === 'function') updateKizginlikAlert();
      // Kızgınlık sekmesindeyse liste yenilensin
      if (typeof loadUreme === 'function' && window._curUremeTab === 'kizginlik') {
        loadUreme('kizginlik');
      }
    }).catch(console.warn);
  } catch (e) {
    // REVIEW #12: bayat override flag'i sonraki hayvanın submit'ini sessizce geçmesin
    globalThis._vwpOverride = false;
    // REVIEW (ön-inceleme, high): hata dalında planlı görev flag'i de sıfırlanmalı —
    // bayat gorev_id ile FARKLI hayvan girilip tekrar submit edilmesin
    globalThis._planliTohumlamaGorevId = null;
    const msg = e?.message || e?.toString() || '';
    // NOT: ABORT_VWP_VIOLATION alt dize olarak VWP_VIOLATION içerir; abort dalı
    // ÖNCE test edilmezse abort hatası doğum-bazlı dala düşer.
    const abortMatch = msg.match(/ABORT_VWP_VIOLATION:(-?\d+):(\d+)/);
    if (abortMatch) {
      const gun = abortMatch[1];
      const limit = abortMatch[2];
      if (btn) { btn.disabled = false; btn.textContent = 'Kaydet'; }
      const ok = confirm(`❗ Abort sonrası VWP dolmadı: ${gun}/${limit} gün.\n\nBu hayvan abort yaptı — yeterli süre geçmemiş.\nYine de kaydetmek istiyor musunuz?`);
      if (ok) {
        globalThis._vwpOverride = true;
        // btn'i aktar — argümansız çağrı tüm if(btn) guard'larını atlıyordu:
        // override RPC'si uçarken buton aktif kalıyor, çift tık = çift kayıt (B13)
        return submitInsem(btn);
      }
      return;
    }
    const vwpMatch = msg.match(/VWP_VIOLATION:(-?\d+):(\d+)/);
    if (vwpMatch) {
      const gun = vwpMatch[1];
      const limit = vwpMatch[2];
      if (btn) { btn.disabled = false; btn.textContent = 'Kaydet'; }
      const ok = confirm(`❗ VWP dolmadı: ${gun}/${limit} gün.\n\nDoğumdan sonra yeterli süre geçmemiş.\nYine de kaydetmek istiyor musunuz?`);
      if (ok) {
        globalThis._vwpOverride = true;
        return submitInsem(btn);
      }
      return;
    }
    toast('❌ Tohumlama kaydedilemedi: ' + getUserMessage(e), true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Kaydet + Kontrol Görevleri'; } }
}

// ── TEKRAR AŞIM ───────────────────────────────
/**
 * Tekrar aşım formunu doğrular, RPC üzerinden kaydeder ve ilgili tabloları yeniler.
 * @param {HTMLElement|null} btn - Tıklanan buton; kaydetme sırasında devre dışı bırakılıp metni değiştirilir.
 * @returns {Promise<void>} Kayıt işleminin tamamlanmasını belirten promise.
 * @rpc tohumlama_tekrar_kaydet
 * @tablo gorev_log (tazeleme), hayvanlar (tazeleme), tohumlama (tazeleme)
 */
async function submitTekrarAsim(btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const hid    = document.getElementById('tr-hid').value;
  const tarih  = document.getElementById('tr-tarih').value;
  const sperma = document.getElementById('tr-sperma').value;
  if (!hid || !tarih || !sperma) { toast('Tarih ve Sperma zorunlu', true); return; }
  if (tarih > bugun()) { toast('Tarih ileri olamaz', true); return; }

  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    await rpc('tohumlama_tekrar_kaydet', {
      p_hayvan_id: hid,
      p_tarih:     tarih,
      p_sperma:    sperma,
      p_hekim_id:  document.getElementById('tr-hekim').value || null,
    });
    toast('✅ Tekrar aşım kaydedildi, görevler güncellendi');
    closeM('m-insem-tekrar');
    document.getElementById('tr-hid').value = '';
    document.getElementById('tr-sperma').value = '';
    pullTables(['tohumlama','gorev_log','hayvanlar']).then(() => {
      renderSafe();
      if (typeof loadUreme === 'function' && window._curUremeTab === 'tohumlama') {
        loadUreme('tohumlama');
      }
    }).catch(console.warn);
  } catch (e) {
    toast('❌ Tekrar aşım kaydedilemedi: ' + getUserMessage(e), true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = '🔁 Tekrar Kaydet + Görevleri Güncelle'; } }
}

/**
 * Belirtilen hayvan ID ve kupe numarasını kullanarak tekrar asım işlemi için form alanlarını doldurur.
 * Hayvan ID'sini, kupe numarasını ve tarihi ayarlar, hekim listesini günceller ve sperma seçimlerini temizler.
 * @param {string} hayvanId - İşlem yapılacak hayvanın ID'si.
 * @param {string} kupeNo - Kupe numarası.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
function openTekrarAsim(hayvanId, kupeNo) {
  document.getElementById('tr-hid').value = hayvanId;
  document.getElementById('tr-kupe-label').textContent = kupeNo;
  document.getElementById('tr-tarih').value = bugun();
  document.getElementById('tr-sperma').value = '';
  document.getElementById('tr-sperma-select').value = '';
  // Hekim: önce i-hekim'den kopyala, boşsa populateHekimSelects ile doldur
  const hekimSel = document.getElementById('tr-hekim');
  const insemHekimSel = document.getElementById('i-hekim');
  if (insemHekimSel && hekimSel && insemHekimSel.innerHTML.trim()) {
    hekimSel.innerHTML = insemHekimSel.innerHTML;
  } else if (typeof populateHekimSelects === 'function') {
    populateHekimSelects();
  }
  openM('m-insem-tekrar');
  // Sperma dropdown'ı otomatik yükle
  if (typeof trSpermaModStok === 'function') trSpermaModStok();
}

// ── KIZGINLIK ────────────────────────────────
/**
 * Kızgınlık kayıt formunu doğrular ve sunucudaki kızgınlık kaydını oluşturur.
 *
 * Çevrimdışıysa veya zorunlu alanlar (küpe, tarih) eksikse hata bildirimi gösterir;
 * tarihi bugünden ileri olamaz. Küpe, sürüdeki bir hayvanla eşleştirilir; eşleşme
 * yoksa kayıt yapılmaz. Kayıt sırasında buton devre dışı bırakılır ve "Kaydediliyor…"
 * metnine alınır; işlem bitince eski haline döndürülür. Başarıda modal kapatılır,
 * form alanları temizlenir ve ilgili tablolar yeniden çekilerek ekran güncellenir.
 * Sunucu, 12 aydan küçük hayvan gibi öneri içeren bir red dönerse öneri mesajla
 * birlikte kullanıcıya gösterilir.
 *
 * @param {HTMLElement|null} btn - Kayıt işlemini tetikleyen buton; işlem sırasında
 *   devre dışı bırakılıp metni değiştirilir, null olabilir.
 * @returns {Promise<void>} Kayıt işleminin sonucunu belirten değer döndürmez;
 *   kullanıcıya toast bildirimleriyle bilgi verilir.
 * @rpc kizginlik_kaydet
 * @tablo gorev_log (tazeleme), kizginlik_log (tazeleme)
 */
async function submitKizginlik(btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const hid   = v('k-hid');
  const tarih = v('k-tarih');
  if (!hid || !tarih) { toast('Küpe ve Tarih zorunlu', true); return; }
  if (tarih > bugun()) { toast('Kızgınlık tarihi ileri tarih olamaz', true); return; }

  const hayvan = hayvanByKupeRef(hid); // K7: küpe eşleşmesinde aktif önce
  if (!hayvan) { toast(`⚠️ "${hid}" sürüde kayıtlı değil`, true); return; }

  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const result = await rpc('kizginlik_kaydet', {
      p_hayvan_id: hayvan.id,
      p_tarih:     tarih,
      p_belirti:   v('k-belirti') || null,
      p_notlar:    v('k-notlar') || null,
    });

    // 12 aydan küçük red dönerse rpc() fırlatır; öneri gövdesi e.data'da taşınır
    toast('✅ Kızgınlık kaydedildi');
    closeM('m-kizginlik');
    ['k-hid','k-notlar'].forEach(cl);
    pullTables(['kizginlik_log','gorev_log']).then(() => {
      renderSafe();
      if (typeof updateKizginlikAlert === 'function') updateKizginlikAlert();
    }).catch(console.warn);
  } catch (e) {
    // Backend'in öneri içeren redleri (ör. 12 aydan küçük kızgınlık) öneriyle göster
    if (e?.data?.oneri) { toast(`⚠️ ${e.message} — ${e.data.oneri}`, true); return; }
    toast(getUserMessage(e), true);
  }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Kaydet'; } }
}

// ── VAKA AÇ (CLN-02) ────────────────────────
// cila2 C1 — kısır hayvanda Ovsync hardblock (istemci aynası; DB 000018 fail-closed).
// OVSYNC ailesi hastalıklarını sablon_hastalik_eslem × tedavi_sablonu'dan çözer.
/**
 * Sablonların protokol_ailesi 'OVSYNC' olanlarının id'lerini alarak bir küme oluşturur.
 * Ardından eslem dizisindeki ve bu id'lerin içinde olan kayıtların disease_id değerlerini filtreleyip döndürür.
 * @param {Array} eslem Filtrelenmesi istenen kayıtların bulunduğu dizi.
 * @param {Array} sablonlar Protokol ailesi kontrolü için referans alınacak sablonların bulunduğu dizi.
 * @returns {Set} disease_id değerlerinden oluşan küme.
 */
function _ovsyncAileHastalikIdleri(eslem, sablonlar){
  const ovids = new Set((sablonlar||[]).filter(s=>s && s.protokol_ailesi==='OVSYNC').map(s=>s.id));
  return new Set((eslem||[]).filter(e=>ovids.has(e.sablon_id)).map(e=>e.disease_id));
}
// Kısır + OVSYNC-aile hastalığıysa Türkçe sebep, değilse null (pure — unit testli).
/**
 * Verilen hayvanın kısır durumu ve diseaseId'nin ovsyncIds içinde olup olmadığını kontrol ederek
 * ilgili protokol durumu hakkında bilgi döndürür.
 * @param {Object} hayvan Kontrol edilecek hayvan nesnesi.
 * @param {string} diseaseId Hastalık ID'si.
 * @param {Set} ovsyncIds Ovsync protokolü ID'lerinden oluşan bir Set.
 * @returns {string|null} Hayvan kısır işaretliyse ve diseaseId ovsyncIds içindeyse 'kısır işaretli — Ovsync protokolü açılamaz' stringini, aksi takdirde null döndürür.
 */
function _kisirOvsyncNedeni(hayvan, diseaseId, ovsyncIds){
  if(!hayvan || !hayvan.kisir || !diseaseId) return null;
  return (ovsyncIds && ovsyncIds.has(diseaseId))
    ? 'kısır işaretli — Ovsync protokolü açılamaz' : null;
}
/**
 * 'sablon_hastalik_eslem' ve 'tedavi_sablonu' tablosundan verileri okuyup eşlemeyi gerçekleştiren fonksiyon.
 * @returns {Set} Eşleme işlemi sonucunda oluşturulan hastalık ID'lerinden oluşan Set.
 */
async function _ovsyncAileHastalikIdSet(){
  try{
    const eslem = await idbGetAll('sablon_hastalik_eslem');
    const sablonlar = await idbGetAll('tedavi_sablonu');
    return _ovsyncAileHastalikIdleri(eslem, sablonlar);
  }catch(e){ console.warn('[ovsync-kisir] eşlem okunamadı — DB katmanı keser:', e); return new Set(); }
}
/** N4-F1 K8 elverişliliği: bayrak açık + (OVSYNC şablon | OVSYNC hastalığı); yoksa false. */
async function _ovsyncKancaDurumu(secm){
  try{
    if(typeof ovsyncTrenAktif!=='function') return false;
    let ayarlar = null;
    try{ ayarlar = await idbGetAll('protokol_ayar'); }
    catch(e){ ayarlar = (typeof getData==='function') ? await getData('protokol_ayar') : null; }
    if(!ovsyncTrenAktif(ayarlar)) return false;
  }catch(e){ return false; }
  const o = (secm && typeof secm==='object') ? secm : {};
  if(o.diseaseId){
    try{ const ids = await _ovsyncAileHastalikIdSet(); if(ids && ids.has(o.diseaseId)) return true; }catch(e){}
  }
  if(o.sablonId){
    try{
      const sablonlar = await idbGetAll('tedavi_sablonu');
      const s = (sablonlar||[]).find(x => x && String(x.id)===String(o.sablonId));
      if(s && s.protokol_ailesi==='OVSYNC') return true;
    }catch(e){}
  }
  return false;
}
/** N4-F1 K8 sorusu (V2 deseni): çekirdek + _ovsyncK8ModalAc; yoksa eski yol. null = vazgeç. */
async function _ovsyncKancaSor(hayvanId, acModalOverride){
  const sorFn = (typeof ovsyncTrenSor==='function') ? ovsyncTrenSor : null;
  const acModal = (typeof acModalOverride==='function') ? acModalOverride
    : ((typeof _ovsyncK8ModalAc==='function') ? _ovsyncK8ModalAc : null);
  const rpcFn = (typeof rpc==='function') ? rpc : null;
  if(!sorFn || !acModal || !rpcFn) return { secim: 'TREN', tarih: null };
  const uyari = (typeof toast==='function') ? toast : function(){};
  const cevrimici = (typeof navigator!=='undefined' && navigator) ? navigator.onLine===true : true;
  return sorFn({ hayvanId: (hayvanId==null ? null : hayvanId), online: cevrimici, rpc: rpcFn, toast: uyari, acModal: acModal, aktif: true });
}
/** N4-F2 q2 uyumluluğu: üretim V5 yolu ui.js caseSablonUygula erken dalıdır.
 * Bu sargı yalnız doğrudan-çağrı testleri için korunur (N4-F1 V5 davranışı:
 * OVSYNC şablonda soru; TREN → çapa geçici tren günü, koş, geri yükle).
 * @returns {Promise<*>} Özgün akışın sonucu (Vazgeç → undefined).
 */
async function _ovsyncV5Sargili(sablonId, orig, acModalOverride){
  let soru = false;
  try{ soru = await _ovsyncKancaDurumu({ sablonId: sablonId }); }catch(e){ soru = false; }
  if(!soru) return orig(sablonId);
  if(typeof navigator!=='undefined' && navigator && navigator.onLine!==true){
    if(typeof toast==='function') toast('İnternet yok'); return;
  }
  let sor = null;
  try{ sor = await _ovsyncKancaSor(null, acModalOverride); }catch(e){ sor = null; }
  if(!sor) return;
  if(sor.secim==='TREN' && sor.tarih){
    const yedek = _cdSablonTarih;
    try{ _cdSablonTarih = sor.tarih; return await orig(sablonId); }
    finally{ _cdSablonTarih = yedek; }
  }
  return orig(sablonId);
}
/** N4-F2 q2 uyumluluk sargısı: üretim V5 yolu ui.js caseSablonUygula
 * içindeki erken daldır (global yeniden atama YOK). Bu kurulum yalnız
 * doğrudan-çağrı testleri için korunur; üretimde çağrılmaz.
 * @returns {boolean} Sargı kurulduysa true.
 */
function _ovsyncV5KancaKur(acModalOverride){
  try{
    if(typeof caseSablonUygula!=='function' || caseSablonUygula._ovsyncV5) return false;
    const orig = caseSablonUygula;
    const sargili = function(sablonId){ return _ovsyncV5Sargili(sablonId, orig, acModalOverride); };
    sargili._ovsyncV5 = true;
    caseSablonUygula = sargili;
    return true;
  }catch(e){ return false; }
}

// diseases dropdown'u DB'den doldur
// K6 — yarış-guard: doldurma çağrıları sıralanır; innerHTML'i yalnız EN SON
// çağrı yazabilir (bayat async doldurma taze seçimi/DOM'u ezmez).
let _ddFillSeq = 0;
/**
 * Hastalık listesini getirir, kızgınlık tedavisi durumu varsa sadece üreme hastalıklarını filtreler,
 * kısır hayvanlarda OVSYNC ile kilitli hastalıkları engeller ve seçiciye gruplandırılmış seçenekleri ekler.
 * @returns {Promise<void>}
 */
async function loadDiseasesDropdown() {
  const sel = g('d-disease-id');
  if (!sel) return;
  const my = ++_ddFillSeq;
  const oncekiDeger = sel.value;
  const list = await idbGetAll('diseases');
  
  // Kızgınlık tedavi akışından geliniyorsa sadece Üreme hastalıklarını göster
  const sadeceUreme = !!globalThis._kizginlikTedaviId;
  const filtrelenmis = sadeceUreme
    ? list.filter(d => (d.category || '').toLowerCase() === 'üreme')
    : list;

  // cila2 C1: kısır işaretli hayvanda OVSYNC-aileli hastalıklar KİLİTLİ
  // (DB 000018 aynası — seçenek görünür ama seçilemez, sebep Türkçe).
  const aktifHayvan = (typeof hayvanByKupeRef === 'function' && v('d-hid')) ? hayvanByKupeRef(v('d-hid')) : null;
  const ovsyncIds = (aktifHayvan && aktifHayvan.kisir) ? await _ovsyncAileHastalikIdSet() : null;

  // Kategoriye göre grupla
  const grouped = {};
  filtrelenmis.forEach(d => {
    const cat = d.category || 'Diğer';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push(d);
  });

  // K6 — bayat async doldurma yazmasın: bu çağrıdan yenisi açıldıysa çık
  // (innerHTML yazımından hemen önce — kilit çözümündeki ikinci await'i de kapsar)
  if (my !== _ddFillSeq) return;

  sel.innerHTML = '<option value="">— Hastalık seçin —</option>';
  Object.keys(grouped).sort((a,b) => a.localeCompare(b, 'tr', {sensitivity:'base'})).forEach(cat => {
    const og = document.createElement('optgroup');
    og.label = cat;
    grouped[cat].forEach(d => {
      const o = document.createElement('option');
      o.value = d.id;
      const kisirKilit = _kisirOvsyncNedeni(aktifHayvan, d.id, ovsyncIds);
      o.textContent = kisirKilit ? `${d.name} — 💲 ${kisirKilit}` : d.name;
      o.disabled = !!kisirKilit;
      o.dataset.category = d.category || '';
      og.appendChild(o);
    });
    sel.appendChild(og);
  });

  // K6 — seçim-koruma: önceki değer yeni listede hâlâ seçilebilir durumdaysa
  // geri koy. Kilitliyse/kalktıysa geri KONMAZ — düşme halinde mevcut
  // onDiseaseSelect zinciri çalışır (kategori etiketi gizle + şablon bloğu
  // kapa); korunursa onDiseaseSelect ÇAĞRILMAZ, DOM'a dokunulmaz.
  if (oncekiDeger) {
    const opt = [...sel.options].find(o => o.value === oncekiDeger);
    if (opt && !opt.disabled) { sel.value = oncekiDeger; return; }
  }

  // Sadece Üreme ise info notu ekle
  if (sadeceUreme) {
    // Önceki notu temizle
    const prev = sel.parentNode.querySelector('.kizginlik-info');
    if (prev) prev.remove();
    const info = document.createElement('div');
    info.style.cssText = 'font-size:.68rem;color:var(--ink3);padding:4px 0;text-align:center';
    info.textContent = '🔴 Kızgınlık tedavisi için üreme hastalıkları listeleniyor';
    info.className = 'kizginlik-info';
    sel.parentNode.insertBefore(info, sel.nextSibling);
  }
}

/**
 * Hastalık seçim listesindeki seçime göre kategori etiketini günceller ve şablon seçimini yeniden oluşturur.
 * @returns {Promise<void>} Şablon seçimi oluşturulduktan sonra çözülen bir Promise.
 */
async function onDiseaseSelect() {
  const sel = g('d-disease-id');
  const catEl = g('d-disease-cat');
  const opt = sel?.selectedOptions[0];
  if (opt?.dataset.category) {
    catEl.textContent = '📂 ' + opt.dataset.category;
    catEl.style.display = 'block';
  } else {
    catEl.style.display = 'none';
  }
  await _renderSablonSecim(sel?.value || '');
}

// #63 — seçili hastalığa bağlı şablonları radio liste olarak göster
// G-20260906-TOPLU-VAKA: container-parametrize edildi — varsayılan argümanlar
// m-disease çağrısını birebir korur (blok: <prefix>-sablon-blok, radio adı:
// <prefix>-sablon, seçim hedefi: d→_seciliSablonId / bc→_bcSeciliSablonId).
/**
 * Belirtilen hastalık ID'si için tedavi şablonlarını listeler ve kullanıcı seçimini kaydeden bir render fonksiyonu.
 * @param {string} diseaseId Seçilecek hastalığın ID'si.
 * @param {string} containerId Şablon listesinin yerleştirileceği DOM elementinin ID'si (varsayılan: 'd-sablon-list').
 * @param {string} prefix Konteyner ve değişken ön ekleri için kullanılan prefix (varsayılan: 'd').
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
async function _renderSablonSecim(diseaseId, containerId='d-sablon-list', prefix='d'){
  const blok = g(prefix+'-sablon-blok'); const list = g(containerId);
  if(prefix==='bc') globalThis._bcSeciliSablonId = null;
  else globalThis._seciliSablonId = null;
  if(!blok || !list) return;
  if(!diseaseId){ blok.style.display='none'; list.innerHTML=''; return; }
  const eslem = (await idbGetAll('sablon_hastalik_eslem')).filter(e=>e.disease_id===diseaseId);
  if(!eslem.length){ blok.style.display='none'; list.innerHTML=''; return; }
  const sablonlar = await idbGetAll('tedavi_sablonu');
  const kalemler  = await idbGetAll('tedavi_sablonu_kalem');
  const list2 = eslem.map(e=>sablonlar.find(s=>s.id===e.sablon_id)).filter(Boolean);
  const radyoAd = prefix+'-sablon';
  let html = '';
  list2.forEach(s=>{
    const sk = kalemler.filter(k=>k.sablon_id===s.id);
    const gun = new Set(sk.map(k=>k.gun_no)).size;
    html += `<label style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:.82rem">
      <input type="radio" name="${radyoAd}" value="${s.id}"> ${esc(s.ad)}
      <span style="color:var(--ink2);font-size:.72rem">${gun} gün · ${sk.length} seans</span></label>`;
  });
  html += `<label style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:.82rem;color:var(--ink2)">
    <input type="radio" name="${radyoAd}" value="" checked> Şablonsuz (boş vaka aç)</label>`;
  list.innerHTML = html;
  blok.style.display='block';
  list.querySelectorAll(`input[name="${radyoAd}"]`).forEach(r=>{
    r.onchange = () => {
      if(prefix==='bc'){
        globalThis._bcSeciliSablonId = r.value || null;
        // V1.1 karşılıklı dışlama (şablon→ilaç): gerçek bir şablon seçildiyse
        // manuel ilaç seçimi tamamen temizlenir. d-prefix (m-disease) davranışı
        // DOKUNULMAZ — bu dal yalnız bc konteynerine dokunur.
        if(r.value) bcSablonIlacTemizle();
        bcButonEtiketi();
      }
      else globalThis._seciliSablonId = r.value || null;
    };
  });
}

/**
 * İnternet bağlantısı, hayvan ve hastalık seçimi doğrulanarak yeni bir vaka oluşturur.
 * Kısırlık ve OVSYNC hastalığı kısıtlamalarını kontrol eder, varsa şablon uygular,
 * kızgınlık tedavi bağlantısı kurar ve ilgili tabloları günceller.
 * @param {HTMLElement} btn Tıklanan buton (opsiyonel).
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 * @rpc create_case, kizginlik_tedavi_baglanti_kur, tedavi_sablon_uygula
 * @tablo cases (tazeleme), diseases (tazeleme), drug_administrations (tazeleme), drugs (tazeleme), gorev_log (tazeleme), islem_log (tazeleme), kizginlik_log (tazeleme), stok_hareket (tazeleme), stok (tazeleme), treatment_day_uygulamalar (tazeleme), treatment_days (tazeleme)
 */
async function submitCase(btn, acModalOverride) {
  const hid       = v('d-hid');
  const diseaseId = v('d-disease-id');
  // N4-F2 K7: çevrimdışı kararı IDB okumasından ÖNCE snapshot'lanır —
  // bayat/bozuk IDB çevrimdışı reddi değiştiremez (fail-closed). İleti ayrımı
  // (Ovsync'e 'İnternet yok') aşağıdaki elverişlilik okumasını kullanır.
  const cevrimdisi = !navigator.onLine;
  // N4-F1 V3 elverişliliği (bayrak açık + Ovsync şablon/hastalık) — çevrimdışı
  // toast dalı buna göre; bayrak kapalıysa aşağıdaki metin/yol birebir eski.
  let ovsyncSoru = false;
  try{ ovsyncSoru = await _ovsyncKancaDurumu({ sablonId: globalThis._seciliSablonId || null, diseaseId: diseaseId || null }); }catch(e){ ovsyncSoru = false; }
  if (cevrimdisi) { toast(ovsyncSoru ? 'İnternet yok' : '⚠️ İnternet bağlantısı gerekli', true); return; }
  if (!hid)       { toast('Hayvan seçilmedi', true); return; }
  if (!diseaseId) { toast('Hastalık seçilmedi', true); return; }

  const hayvan = hayvanByKupeRef(hid); // K7: küpe eşleşmesinde aktif önce
  if (!hayvan) { toast(`⚠️ "${hid}" sürüde kayıtlı değil`, true); return; }

  // Muayene sonucundan açıldıysa bağlam (§20.6): closeM siler, kapanıştan önce oku. d-hid düzenlenebilir; kızgınlık bağlam taşımaz.
  const htMuayene = globalThis._kizginlikTedaviId ? null : globalThis._htMuayeneVaka;
  if (htMuayene && hayvan.id !== htMuayene.hayvanId) { toast('⚠️ Bu vaka muayene edilen hayvana açılmalı', true); return; }

  // cila2 C1: kısır + OVSYNC-aile hastalığı → istemcide engelle (DB 000018 aynası)
  if (hayvan.kisir) {
    const ovsyncIds = await _ovsyncAileHastalikIdSet();
    const kisirNeden = _kisirOvsyncNedeni(hayvan, diseaseId, ovsyncIds);
    if (kisirNeden) { toast(`⚠️ ${hayvan.kupe_no || hid}: ${kisirNeden}`, true); return; }
  }

  // N4-F1 V3: elverişliyse create_case ÖNCESİ soru (kopya yok: ovsyncTrenSor);
  // Vazgeç/hata → RPC yok, form açık kalır. TREN tarihi şablon çağrılarına taşınır.
  let ovsyncTrenTarihi = null;
  if (ovsyncSoru) {
    let sor = null;
    try{ sor = await _ovsyncKancaSor(hayvan.id, acModalOverride); }catch(e){ sor = null; }
    if (!sor) return;
    if (sor.secim === 'TREN' && sor.tarih) ovsyncTrenTarihi = sor.tarih;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Açılıyor…'; }
  const kizginlikKayitId = globalThis._kizginlikTedaviId; // closeM m-disease işareti siler; kapanıştan önce oku
  try {
    const res = await rpc('create_case', {
      p_animal_id:  hayvan.id,
      p_disease_id: diseaseId,
      p_notes:      v('d-case-notes') || null,
    });
    // rpc() hata ve ok:false'te throw eder — create_case başarıda ok:true döner
    // #63 — şablon seçildiyse tek tıkla tüm planı uygula
    const sablonId = globalThis._seciliSablonId;
    if (sablonId && res?.case_id) {
      // §18.8 PG kapı sarmalı (rpcSeansTamamla kalıbı): onaylı tekrar aynı parametrelerle. catch da kullanır, try dışında.
      let r = null;
      const cagri = async (onay, gerekce) => (r = await rpc('tedavi_sablon_uygula', { p_case_id: res.case_id, p_sablon_id: sablonId, p_pg_onay: !!onay, p_pg_gerekce: gerekce || null, ...(ovsyncTrenTarihi ? { p_baslangic_tarihi: ovsyncTrenTarihi } : {}) }));
      try {
        await cagri(false, null);
        await _vakaSablonSonu(res.case_id, sablonId, r);
      } catch(e) {
        // Madde 2: PG reddinde return YOK — kapı ekranı açıldıysa akış kapanışa düşer.
        if (typeof _pgKapiHata !== 'function' || !_pgKapiHata(e, cagri, () => _vakaSablonOnaySonu(res.case_id, sablonId, r))) toast('Vaka açıldı ama şablon uygulanamadı: '+e.message, true);
        else { window.__pgKapiVazgec = _vakaPlanUygulanmadi; window.__pgKapiBosAta = _vakaBosAtaKanca(res.case_id, sablonId, x => { r = x; }, ovsyncTrenTarihi, acModalOverride); }
      }
    } else {
      toast('✅ Vaka açıldı');
    }
    globalThis._seciliSablonId = null;
    closeM('m-disease');
    cl('d-hid'); cl('d-case-notes');
    g('d-disease-id').value = '';
    g('d-disease-cat').style.display = 'none';
    { const sb = g('d-sablon-blok'); if (sb) sb.style.display = 'none'; }
    await _vakaTazele(async () => {
      await pullTables(['cases','diseases','drugs','kizginlik_log','islem_log','treatment_days','treatment_day_uygulamalar','drug_administrations','stok','stok_hareket','gorev_log']);
      _drugsCache = [];
      await loadDrugsCache();
    });
    // Kızgınlık tedavi bağlantısı
    if (kizginlikKayitId && res?.case_id) {
      try {
        await rpc('kizginlik_tedavi_baglanti_kur', {
          p_kayit_id: kizginlikKayitId,
          p_case_id:  res.case_id
        });
        toast('🔗 Kızgınlık tedaviye bağlandı');
      } catch (e) {
        toast('⚠️ Kızgınlık-case bağlantısı kurulamadı: ' + e.message, true);
      }
    }
    // Hayvan kartını güncelle + vakayı göster
    if (res?.case_id) {
      await _vakaTazele(() => openDet(hayvan.id, _detAcik())); // kart-tazeleme T3: kart zaten açıksa yerinde tazele (keepTab), kapalıysa ilk açış
      await _vakaSonrasiAkis(hayvan.id, res.case_id, () => openCaseDet(res.case_id), !!kizginlikKayitId, htMuayene);
    }
  } catch (e) {
    // P10: elle vaka aç yolu (create_case) TAKIP_ACIK kapısından geçer (P3b) —
    // onaylı tekrar p_takip_onay=true ile; şablon zinciri seçildiyse retry'da
    // aynen koşar (mevcut akışın aynısı).
    const caseTakipRetry = async () => {
      const res2 = await rpc('create_case', {
        p_animal_id: hayvan.id,
        p_disease_id: diseaseId,
        p_notes: v('d-case-notes') || null,
        p_takip_onay: true,
      });
      const sablonId2 = globalThis._seciliSablonId;
      if (sablonId2 && res2?.case_id) {
        // §18.8 PG kapı sarmalı (rpcSeansTamamla kalıbı): onaylı tekrar aynı parametrelerle. catch da kullanır, try dışında.
        let r2 = null;
        const cagri = async (onay, gerekce) => (r2 = await rpc('tedavi_sablon_uygula', { p_case_id: res2.case_id, p_sablon_id: sablonId2, p_pg_onay: !!onay, p_pg_gerekce: gerekce || null, ...(ovsyncTrenTarihi ? { p_baslangic_tarihi: ovsyncTrenTarihi } : {}) }));
        try {
          await cagri(false, null);
          await _vakaSablonSonu(res2.case_id, sablonId2, r2);
        } catch (e3) {
          // Madde 2: PG reddinde return YOK — akış kapanışa düşer.
          if (typeof _pgKapiHata !== 'function' || !_pgKapiHata(e3, cagri, () => _vakaSablonOnaySonu(res2.case_id, sablonId2, r2))) toast('Vaka açıldı ama şablon uygulanamadı: '+e3.message, true);
          else { window.__pgKapiVazgec = _vakaPlanUygulanmadi; window.__pgKapiBosAta = _vakaBosAtaKanca(res2.case_id, sablonId2, x => { r2 = x; }, ovsyncTrenTarihi, acModalOverride); }
        }
        globalThis._seciliSablonId = null;
      } else {
        toast('✅ Vaka açıldı');
      }
      closeM('m-disease');
      cl('d-hid'); cl('d-case-notes');
      await pullTables(['cases','diseases','drugs','kizginlik_log','islem_log','treatment_days','treatment_day_uygulamalar','drug_administrations','stok','stok_hareket','gorev_log']).catch(() => {});
      if (res2?.case_id) {
        await _vakaTazele(() => openDet(hayvan.id));
        await _vakaSonrasiAkis(hayvan.id, res2.case_id, () => openCaseDet(res2.case_id), !!kizginlikKayitId, htMuayene);
      }
      return res2;
    };
    if (typeof _takipAcikHata === 'function' && _takipAcikHata(e, caseTakipRetry, { kupe: hayvan.kupe_no || hayvan.devlet_kupe || '', islem: 'vaka açılsın mı?' })) return;
    toast(getUserMessage(e), true);
  }
  finally { if (btn) { btn.disabled = false; btn.textContent = '🏥 Vakayı Aç'; } }
}

/**
 * Plan uygulandıktan sonra planlı tohumlama görevi ve uyarılar: normal yol ve PG onayı aynı adımdan geçer. Görev kaynak anahtarıyla tekildir; görev hatası planı geri almaz.
 * @rpc tedavi_sablon_tohumlama_gorev_ekle
 */
async function _vakaSablonSonu(caseId, sablonId, r) {
  let planli = null;
  try { planli = await rpc('tedavi_sablon_tohumlama_gorev_ekle', { p_case_id: caseId, p_sablon_id: sablonId }); }
  catch (e) { toast('⚠️ Plan uygulandı, planlı tohumlama görevi açılamadı: ' + e.message, true); }
  if (r?.atlanan?.length) toast(`⚠️ ${r.atlanan.length} kalem atlandı (silinmiş ilaç)`, true);
  // Şablonda tohumlama var ama hayvan uygun değilse (erkek/12 aydan küçük/gebe)
  // görev sessizce atlanır — kullanıcı nedenini görsün.
  if (planli?.sebep) toast(`ℹ️ Planlı tohumlama görevi açılmadı: ${planli.sebep}`, true);
  toast(`✅ Vaka açıldı + şablon uygulandı (${r?.gun_sayisi||0} gün)${planli?.olustu?' + tohumlama':''}`);
}

/** PG onaylı tekrar başarılı (_pgKapiOnayliTekrar sonra): plan yazıldı; ekran tazelenir. */
async function _vakaSablonOnaySonu(caseId, sablonId, r) {
  await _vakaSablonSonu(caseId, sablonId, r);
  await _vakaTazele(async () => {
    await pullTables(RPC_TABLES.tedavi_sablon_uygula);
    _drugsCache = [];
    await loadDrugsCache();
  });
  if (typeof _curCase === 'undefined' || _curCase?.id !== caseId) return;
  await _vakaTazele(() => renderCaseTimeline(caseId));
  // Ayrı adım: close_case gün denetlemez, bayat düğme açık günlü vakayı kapattırır (emsal caseSablonUygula).
  await _vakaTazele(() => _updateKapatBtn(caseId));
}

/**
 * §18.8 şablonlu vaka kapısı (sahip 2026-11-05): "Boş ata ve uygula" tohumlamayı Boş atar ve seçilen planı
 * tek işlemde yazar; dönen plan sonucu `yaz` ile çağıranın başarı kapanışına (sonra) gider.
 * Vaka Aç (submitCase) ve vaka detayı (ui.js caseSablonUygula, `baslangic` = planın ilk günü) kullanır.
 * @rpc tedavi_sablon_bos_ata_uygula
 */
function _vakaBosAtaKanca(caseId, sablonId, yaz, baslangic, acModalOverride) {
  return async (tohumlamaId, gerekce) => {
    // N4-F1 V6: tarih kararsız + OVSYNC şablonsa soru; TREN → tren günü,
    // Vazgeç → RPC yok. Kararlı tarih (V3/V5 zinciri) sorusuz taşınır.
    // Çekirdek/modal yoksa eşzamanlı eski yol (çift-dokunuş zamanlaması korunur).
    let tarih = baslangic || null;
    const sorulabilir = typeof ovsyncTrenSor === 'function'
      && (typeof acModalOverride === 'function' || typeof _ovsyncK8ModalAc === 'function');
    if (!tarih && sorulabilir) {
      let soru = false;
      try{ soru = await _ovsyncKancaDurumu({ sablonId: sablonId }); }catch(e){ soru = false; }
      if (soru) {
        let sor = null;
        try{ sor = await _ovsyncKancaSor(null, acModalOverride); }catch(e){ sor = null; }
        if (!sor) return null;
        if (sor.secim === 'TREN' && sor.tarih) tarih = sor.tarih;
      }
    }
    return yaz(await rpc('tedavi_sablon_bos_ata_uygula',
      { p_case_id: caseId, p_sablon_id: sablonId, p_tohumlama_id: tohumlamaId, p_gerekce: gerekce, p_baslangic_tarihi: tarih }));
  };
}

/** PG kapısı onaysız kapandı (_pgKapiKapat): vaka durur, plan yazılmadı. */
function _vakaPlanUygulanmadi() { toast('⚠️ Vaka kayıtlı, tedavi planı uygulanmadı', true); }

/** Vaka kayıtlıdır: tazeleme ya da kart hatası bağı ve soruyu kesmez, dış catch'e düşüp "vaka açılamadı" gibi görünmez (§20.6). */
async function _vakaTazele(adim) {
  try { await adim(); } catch (e) { console.warn('⚠️ Vaka sonrası tazeleme:', e); }
}

/** Takip sorusunu vakayı etkilemeden açar (§20.5, spec §6); hata yalnız uyarıdır. */
async function _htVakaSonrasiGuvenli(hayvanId, caseId) {
  try { await htVakaSonrasi(hayvanId, caseId); }
  catch (e) { console.warn('⚠️ Vaka sonrası takip penceresi:', e); toast('⚠️ Vaka kayıtlı, takip penceresi açılamadı', true); }
}

/** Vaka detayı bitince muayene bağlanır, takip sorulur: pencere üstte kalır; detay hatası kayıtlı vakaya hata göstermez. */
async function _vakaSonrasiAkis(hayvanId, caseId, detayAc, kizginliktan, muayene) {
  try { await detayAc(); } catch (e) { console.warn('⚠️ Vaka detayı açılamadı:', e); }
  if (muayene) await htMuayeneVakaBagla(muayene, caseId);
  if (!kizginliktan) await _htVakaSonrasiGuvenli(hayvanId, caseId);
}

// ── TOPLU VAKA (m-bulk-case) — G-20260906-TOPLU-VAKA ──
// Tek küpe yerine çoklu küpe: autocomplete chip + toplu yapıştır.
// Submit akışı W3'te (submitBulkCase); burada form kabuğu + seçim mekaniği.
//
// State sözleşmesi (W3 için):
//   globalThis._bcHayvanlar     → [{id, kupe}] — chip listesi (id dedupe'lu)
//   globalThis._bcSeciliSablonId→ string|null  — bc-sablon-list radio seçimi
//
// V2.1 çoklu gün plan editörü state'i (gün kartları + seans-grup dili):
//   globalThis._bcGunler → [{gun, seanslar}] — 'gun' KULLANICI SEÇİMİDİR
//     (boşluklu plan 1,5 geçerli; 1..31; silme diğer № KORUR). Dizi ASC
//     sıralı. seanslar: [{saat:'HH:MM', ilaclar:{<drugId>:{name, dose,
//     unit, route, legacy, stock_id}}}] — kalem [Seansı Ekle] onayıyla
//     yazılır (draft değil). Detay: plan bölümü başındaki sözleşme.
//   globalThis._bcAktifGunCard → number|null (açık gün kartı)
//   globalThis._bcSeansFormGun → number|null (açık '＋ seans ekle' formu)
/**
 * Verilen nesenden 'kupe_no', 'devlet_kupe' veya 'id' alanlarından ilk bulunanı döndürür.
 * @param {Object} h Nesne.
 * @returns {string|null} Bulunan değer veya null.
 */
function _bcKupeGoster(h){ return h.kupe_no || h.devlet_kupe || h.id; }

// m-bulk-case açılış yükleyicisi — openM hook'u ve 'open-bulk-case' aksiyonu çağırır.
// Hastalık dropdown'u loadDiseasesDropdown ile aynı kaynaktan gruplanır; kızgınlık
// üreme-filtresi (globalThis._kizginlikTedaviId) TOPLU akışa sızdırılmaz.
/**
 * Bulk case form sayfasını sıfırlar, gün kartlarını ve seans formlarını başlatır,
 * şablon alanlarını gizler, varsayılan tarih/saat ayarlarını yapar, ilaç önbelleğini yükler,
 * hastalık listesini kategoriye göre gruplayarak dropdown menüsüne doldurur.
 * @returns {Promise<void>} İşlem tamamlandığında undefined döndürür.
 */
async function loadBulkCaseForm(){
  globalThis._bcHayvanlar = [];
  globalThis._bcSeciliSablonId = null;
  // V2.1 — gün kartları sıfırlama: TEK gün (№ 1, seanssız); gün 1'in
  // '＋ Bu güne seans ekle' formu AÇIK gelir. Gün № kullanıcı seçimidir;
  // başlık tarihleri bc-tarih'ten hesaplanır (bcPlanRender).
  globalThis._bcGunler = [{ gun: 1, seanslar: [] }];
  globalThis._bcAktifGunCard = 1;
  globalThis._bcSeansFormGun = 1;
  cl('bc-hid'); cl('bc-yapistir'); cl('bc-notes');
  const ac = g('ac-bchid'); if(ac) ac.style.display='none';
  const catEl = g('bc-disease-cat'); if(catEl){ catEl.textContent=''; catEl.style.display='none'; }
  const sb = g('bc-sablon-blok'); if(sb) sb.style.display='none';
  const sl = g('bc-sablon-list'); if(sl) sl.innerHTML='';
  const hn = g('bc-bulunamayan'); if(hn){ hn.textContent=''; hn.style.display='none'; }
  const sonuc = g('bc-sonuc'); if(sonuc){ sonuc.innerHTML=''; sonuc.style.display='none'; }
  const menu = g('bc-gun-ekle-menu'); if(menu) menu.style.display = 'none';
  // V2.3 (W18) — 📂 şablon yükle alanı modal açılışında kapalı başlar.
  const yukleAlan = g('bc-sablon-yukle-alan'); if(yukleAlan) yukleAlan.style.display = 'none';
  // V1.2 — tarih + tohumlama sıfırlama: tarih bugün (takvimde min bugün —
  // geçmiş seçilemez), saat 08:00, gün 0, kutu kapalı; blok DURUMU
  // (disabled/aktif) bcChipsRender'da kurulur. V2.3-W20: yazma TEK kapı
  // bcTarihYaz — görüntü DD.MM.YYYY + kanonik ISO birlikte kurulur.
  bcTarihYaz(bugun());
  saatYaz('bc-tohum-saat', '08:00');
  const tohumGunEl = g('bc-tohum-gun'); if(tohumGunEl) tohumGunEl.value = '0';
  const tohumChkEl = g('bc-tohum'); if(tohumChkEl) tohumChkEl.checked = false;
  bcTarihIpucuGuncelle();
  if(!(_drugsCache && _drugsCache.length)){ try { await loadDrugsCache(); } catch(_) {} }
  bcPlanRender(); // gün kartları + açık seans formu (ilaç listesi dahil)
  bcChipsRender();
  bcButonEtiketi();
  const sel = g('bc-disease-id');
  if(!sel) return;
  const list = await idbGetAll('diseases');
  const grouped = {};
  list.forEach(d => {
    const kategori = d.category || 'Diğer';
    if (!grouped[kategori]) grouped[kategori] = [];
    grouped[kategori].push(d);
  });
  sel.innerHTML = '<option value="">— Hastalık seçin —</option>';
  Object.keys(grouped).sort((a,b) => a.localeCompare(b, 'tr', {sensitivity:'base'})).forEach(kategori => {
    const og = document.createElement('optgroup');
    og.label = kategori;
    grouped[kategori].forEach(d => {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.name;
      o.dataset.category = d.category || '';
      og.appendChild(o);
    });
    sel.appendChild(og);
  });
}

// m-bulk-case hastalık seçimi — onDiseaseSelect aynası (bc konteynerleri, bc şablon state'i)
/**
 * Seçilen hastalık kaydının kategori bilgisini gösterir veya gizler ve ilgili şablon listesini yeniden oluşturur.
 * @returns {Promise<void>} Şablon seçimi oluşturulduktan sonra tamamlanan promise.
 */
async function bcDiseaseSelect() {
  const sel = g('bc-disease-id');
  const catEl = g('bc-disease-cat');
  const opt = sel?.selectedOptions[0];
  if (opt?.dataset.category) {
    catEl.textContent = '📂 ' + opt.dataset.category;
    catEl.style.display = 'block';
  } else {
    catEl.style.display = 'none';
  }
  await _renderSablonSecim(sel?.value || '', 'bc-sablon-list', 'bc');
}

// Chip mekaniği — _bcHayvanlar id bazlı dedupe'lu, sıra korunur
// V1.2: cinsiyet/dogum_tarihi/durum da taşınır — tohumlama uygunluk ön-kontrolü
// (bcTohumUygunOlmayanlar) ve blok görünürlüğü bu alanlardan okur.
/**
 * Kimliği olan hayvanı küpe bilgisiyle birlikte global hayvan listesine ekler; kimlik yoksa veya hayvan zaten listede varsa eklemez.
 * @param {Object} hayvan - Eklenecek hayvan kaydı.
 * @returns {boolean} Hayvan başarıyla eklendiyse true, kimlik yoksa veya zaten listede varsa false.
 */
function bcChipEkle(hayvan){
  if(!hayvan?.id) return false;
  globalThis._bcHayvanlar = globalThis._bcHayvanlar || [];
  if(globalThis._bcHayvanlar.some(x=>x.id===hayvan.id)) return false;
  globalThis._bcHayvanlar.push({
    id: hayvan.id,
    kupe: _bcKupeGoster(hayvan),
    cinsiyet: hayvan.cinsiyet ?? null,
    dogum_tarihi: hayvan.dogum_tarihi ?? null,
    durum: hayvan.durum ?? null,
    kisir: !!hayvan.kisir, // K6 — submitBulkCase kısır-düşme filtresi (2529) bunu okur
  });
  bcChipsRender();
  return true;
}
/**
 * Belirtilen ID'ye sahip hayvanı listeden çıkarır ve arayüzü günceller.
 * @param {number} id Çıkarılacak hayvanın benzersiz kimlik numarası.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
function bcChipCikar(id){
  globalThis._bcHayvanlar = (globalThis._bcHayvanlar||[]).filter(x=>x.id!==id);
  bcChipsRender();
}
/**
 * 'bc-chips' kutusunu güncel hayvan listesine göre render eder, sayacı günceller ve tohumlama bloğunun durumunu (aktif/devre dışı) ayarlar.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcChipsRender(){
  const kutu = g('bc-chips');
  const sayac = g('bc-sayac');
  const liste = globalThis._bcHayvanlar || [];
  if(kutu){
    kutu.innerHTML = liste.map(h =>
      `<span class="chip chip-g" style="gap:6px">${escAttr(h.kupe)}` +
      `<button type="button" data-action="bc-chip-sil" data-id="${escAttr(h.id)}" aria-label="Çıkar"` +
      ` style="background:none;border:none;color:inherit;font:inherit;font-weight:700;cursor:pointer;padding:0;line-height:1">✕</button></span>`
    ).join('');
  }
  if(sayac) sayac.textContent = liste.length + ' hayvan';
  // V2 — tohumlama bloğu keşfedilebilirliği: blok HER ZAMAN görünür; yalnız
  // duruma göre disabled olur (opacity .5 + pointer-events:none). İşaret
  // durumu KORUNUR — disabled iken kutu tıklanamaz, gizlenince sessizce
  // sıfırlanmaz (eski display:none + silent-uncheck davranışı kaldırıldı).
  const tohumBlok = g('bc-tohum-blok');
  if(tohumBlok){
    const d = bcTohumBlokDurumu(liste);
    tohumBlok.style.opacity = d.mod === 'aktif' ? '' : '.5';
    tohumBlok.style.pointerEvents = d.mod === 'aktif' ? '' : 'none';
    const ipucu = g('bc-tohum-ipucu');
    if(ipucu){
      ipucu.textContent = d.ipucu;
      ipucu.style.color = d.mod === 'disabled-erkek' ? 'var(--red)' : '';
    }
  }
  // V1.1 — chip değişimi buton etiketini de tazeler (manuel↔şablon modu)
  bcButonEtiketi();
}

// Yapıştırma kutusu → token listesi (satır/virgül/noktalı virgül, trim, boş at, dedupe)
/**
 * Metin parametresindeki satır, virgül ve noktalı virgül karakterleriyle ayrılmış,
 * boşlukları temizlenmiş ve boş olan öğeleri filtrelenmiş benzersiz değerleri döndürür.
 * @param {string} metin İşlenecek metin stringi.
 * @returns {string[]} Temizlenmiş ve benzersiz metin parçalarından oluşan dizi.
 */
function bcKupeParse(metin){
  return [...new Set(String(metin||'').split(/[\n,;]+/).map(t=>t.trim()).filter(Boolean))];
}
// Toplu çözümleme: her token hayvanByKupeRef ile çözülür (K7: aktif öncelikli),
// bulunan chip'e düşer, bulunamayan kırmızı listede. Tümü çözülürse kutu temizlenir.
/**
 * Yapıştırma kutusundan okunan tokenleri işleyerek ilgili hayvanları sisteme ekler.
 * Tokenler parse edilir, bulunanlar hayvan listesi eklenir, bulunamayanlar hata kutusuna yazdırılır.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcYapistirCoz(){
  const kutu = g('bc-yapistir');
  const hataKutu = g('bc-bulunamayan');
  const tokenler = bcKupeParse(kutu?.value);
  if(!tokenler.length){ toast('⚠️ Yapıştırma kutusu boş', true); return; }
  const once = (globalThis._bcHayvanlar||[]).length;
  const bulunamayan = [];
  tokenler.forEach(tok=>{
    const h = hayvanByKupeRef(tok);
    if(h) bcChipEkle(h);
    else bulunamayan.push(tok);
  });
  const eklenen = (globalThis._bcHayvanlar||[]).length - once;
  if(hataKutu){
    if(bulunamayan.length){
      hataKutu.textContent = 'Bulunamadı: ' + bulunamayan.join(', ');
      hataKutu.style.display = 'block';
    } else {
      hataKutu.textContent = '';
      hataKutu.style.display = 'none';
    }
  }
  if(bulunamayan.length){
    toast(`⚠️ ${eklenen} hayvan eklendi, ${bulunamayan.length} bulunamadı`, true);
  } else {
    if(kutu) kutu.value = '';
    toast(`✅ ${eklenen} hayvan eklendi`);
  }
}

// ── TOPLU VAKA TARİH + TOHUMLAMA (V1.2) ──────────────────────────────
// RPC v3 sözleşmesi (W7): vaka_toplu_ac(..., p_tarih, p_tohumlama,
// p_tohumlama_gun_offset, p_tohumlama_saat). p_tarih planlanan başlangıç —
// şablon/manuel günler ve tohumlama anchor'u ona oturur; NULL = bugün.
// p_tohumlama HER AÇILAN vaka için işlenir; sonucu acilan[i].tohumlama =
// {olustu:true, gorev_id} | {olustu:false, sebep}. Sunucu sebep cümleleri
// birebir: 'Erkek hayvana tohumlama görevi açılmaz',
// 'Hayvan hedef tarihte 12 aydan küçük', 'Hayvan gebe',
// 'Bu vakada zaten açık bir planlı tohumlama var'.

// YYYY-MM-DD → Date.UTC gün sayısı (TZ-safe; new Date(string) KULLANMA —
// yerel saat dilimi kaydırması 365 gün sınırını 1 güne kaydırabilir).
/**
 * Verilen tarih stringini (YYYY-MM-DD formatında) alıp Unix zaman dilimindeki UTC gün sayısına dönüştürür.
 * @param {string} t Tarih stringi (YYYY-MM-DD formatında).
 * @returns {number|null} Hesaplanmış UTC gün sayısı veya geçersiz giriş için null.
 */
function _bcUtcGun(t){
  const p = String(t || '').split('-').map(Number);
  if(p.length !== 3 || p.some(x => !Number.isFinite(x))) return null;
  return Date.UTC(p[0], p[1] - 1, p[2]) / 86400000;
}

// Geçmiş plan tarihi mi? YYYY-MM-DD string karşılaştırması yeterli (sıralı biçim).
// Boş/null → false: doğrulama yok, NULL=bugün kararı sunucunun.
/**
 * Verilen tarih stringini bugünün tarih stringi ile karşılaştırarak geçmiş plan tarihini kontrol eder.
 * @param {string} tarihStr - Karşılaştırılacak tarih stringi.
 * @param {string} bugunStr - Bugünün tarih stringi.
 * @returns {boolean} Geçmiş tarih ise true, yoksa false döndürür.
 */
function bcGecmisPlanTarihiMi(tarihStr, bugunStr){
  if(!tarihStr) return false;
  return String(tarihStr) < String(bugunStr);
}

// Tohumlama uygunluk ön-kontrolü — sunucu kural aynası (bcTohumUygunOlmayanlar):
//   durum!=='Aktif'                 → 'Hayvan aktif değil'
//   cinsiyet==='Erkek'              → 'Erkek hayvana tohumlama görevi açılmaz'
//   hedefte yaş < 365 gün           → 'Hayvan hedef tarihte 12 aydan küçük'
// Gebe istisnası İSTEMCİDE YOK (sunucu teyitli — onay metninde belirtilir).
// dogum_tarihi null ise yaş kuralı atlanır (sunucu paritesi). Saf, DOM'suz.
function bcTohumUygunOlmayanlar(hayvanlar, hedefTarihStr){
  const hedefGun = _bcUtcGun(hedefTarihStr);
  return (hayvanlar || []).filter(h => {
    if(!h?.id) return false;
    if(h.durum !== 'Aktif') return true;
    if(h.cinsiyet === 'Erkek') return true;
    const dGun = _bcUtcGun(h.dogum_tarihi);
    if(dGun !== null && hedefGun !== null && (hedefGun - dGun) < 365) return true;
    return false;
  }).map(h => ({
    id: h.id,
    kupe: h.kupe,
    sebep: h.durum !== 'Aktif' ? 'Hayvan aktif değil'
      : h.cinsiyet === 'Erkek' ? 'Erkek hayvana tohumlama görevi açılmaz'
      : 'Hayvan hedef tarihte 12 aydan küçük',
  }));
}

// Tohumlama hedef tarihi: p_tarih (+ gün ofseti); p_tarih null → bugün.
// Yalnız submit/uyarı yolunda kullanılır (dFwd/bugun runtime global'leri).
function bcTohumHedefTarih(tarihStr, gun){
  return dFwd(tarihStr || bugun(), Math.max(0, Number(gun) || 0));
}

// V2 — tohumlama bloğu DURUMU (saf, DOM'suz): blok daima görünür; bu fonksiyon
// yalnız disabled/aktif modunu ve dinamik ipucu metnini üretir. Uygulayıcı
// bcChipsRender (opacity/pointer-events + bc-tohum-ipucu rengi):
//   disabled-bos   → seçim yok; 'Hayvan seçince aktifleşir'
//   disabled-erkek → tümü Erkek; kırmızı uyarı, hâlâ disabled
//   aktif          → orijinal uygunluk ipucu, tam opaklık
/**
 * Verilen hayvan listesine göre tohumlama bloğunun durumunu ve ilgili ipuçlarını belirler.
 * @param {Array} hayvanlar Kontrol edilecek hayvan kayıtlarından oluşan dizi.
 * @returns {Object} Durum kodunu ('disabled-bos', 'disabled-erkek', 'aktif') ve açıklama ipucunu içeren nesne.
 */
function bcTohumBlokDurumu(hayvanlar){
  const liste = hayvanlar || [];
  if(!liste.length) return { mod: 'disabled-bos', ipucu: 'Hayvan seçince aktifleşir' };
  if(liste.every(h => h.cinsiyet === 'Erkek')){
    return { mod: 'disabled-erkek', ipucu: 'Seçili hayvanların tümü erkek — tohumlama uygulanamaz' };
  }
  return {
    mod: 'aktif',
    ipucu: 'Erkek, 12 aydan küçük ve gebe hayvanlara tohumlama açılmaz — bunlar sebebiyle listede atlanır. Şablonun kendi tohumlama planı varsa o geçerli olur.',
  };
}

// bc-tarih ipucu: ileri tarih seçildiyse planlama cümlesi, aksi halde varsayılan.
// V2.3-W20: tarih bcTarihDeger()'den (kanonik ISO) okunur ve bcIsoTrGoster ile
// TR (DD.MM.YYYY) gösterilir — tarih çevresindeki boşluklar cümlenin parçasıdır
// (sahibe ekranındaki 'günleri2026-09-09gününe' bitişikliği kilitlenir).
function bcTarihIpucuGuncelle(){
  const ipucu = g('bc-tarih-ipucu');
  if(!ipucu) return;
  const t = bcTarihDeger();
  ipucu.textContent = t
    ? 'Vaka ve tüm tedavi günleri ' + bcIsoTrGoster(t) + ' gününe planlanacak'
    : 'Tarih boş bırakılırsa vakalar bugün açılır.';
}

// ═══ V2.3-W20/W21 — TEDAVİ TARİHİ GÖSTERİM/DEĞER AYRIMI ═══
// Kök teşhis (sahibe ekran görüntüleri, 2026-09-07): #bc-tarih type=date idi;
// GÖRÜNEN string tarayıcı yereline göre çiziliyordu (in-app en-US →
// '09/26/2026' MM/DD/YYYY) — hesap ve hint ISO'su doğruydu ama sahibe alanı
// ters okudu ('gün değiştiriyorum ay değişiyor'). W20'de readonly metin input
// + 📅 butonu geldi; W21'de sahibe 'iki buton da acayip duruyo ve ikisinin
// de aynı işlevi var' dedi → İKİSİ TEK BUTONA indirildi: #bc-tarih artık
// BUTTON, görünen '📅 DD.MM.YYYY' (locale BAĞIMSIZ), kanonik ISO
// globalThis._bcTarihIso'da. Görüntü ve değer ASLA ayrışmaz: yazma TEK kapı
// bcTarihYaz, okuma TEK kapı bcTarihDeger — bu alanda v('bc-tarih') okuması
// YASAK (buton .value'suz; değer asla input.value'dan OKUNMAZ).

// 'YYYY-MM-DD' → 'DD.MM.YYYY' (SAF — toLocaleString/new Date YOK; yerelden
// bağımsız string dilimleme). Biçim dışı / ay 01-12 veya gün 01-31 dışı → ''
// (bugün fallback YOK — boş alan placeholder gösterir).
/**
 * ISO 8601 formatındaki tarih stringini (YYYY-MM-DD) Türkçe tarih formatına (GG.AY.YYYY) dönüştürür.
 * @param {string} iso ISO 8601 formatında bir tarih stringi (örn: "2023-10-05").
 * @returns {string} Türkçe formatında tarih stringi (örn: "05.10.2023") veya geçersiz giriş için boş string.
 */
function bcIsoTrGoster(iso){
  const s = String(iso || '');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const p = s.split('-');
  const ay = Number(p[1]), gun = Number(p[2]);
  if(ay < 1 || ay > 12 || gun < 1 || gun > 31) return '';
  return p[2] + '.' + p[1] + '.' + p[0];
}

// 'DD.MM.YYYY' → 'YYYY-MM-DD' (SAF — bcIsoTrGoster'in yuvarlama çifti).
// Biçim dışı / aralık dışı → ''.
/**
 * "GG.AA.YYYY" formatında bir tarih stringini alır ve "YYYY-MM-DD" formatına dönüştürür.
 * Geçersiz tarih formatı veya mantıksal olarak hatalı tarihler (örneğin 32. gün) için boş string döndürür.
 * @param {string} tr "GG.AA.YYYY" formatında bir tarih stringi.
 * @returns {string} "YYYY-MM-DD" formatında geçerli bir tarih stringi veya boş string.
 */
function bcTrGosterIso(tr){
  const s = String(tr || '').trim();
  const m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if(!m) return '';
  const gun = Number(m[1]), ay = Number(m[2]);
  if(ay < 1 || ay > 12 || gun < 1 || gun > 31) return '';
  return m[3] + '-' + m[2] + '-' + m[1];
}

// Kanonik ISO okuma — m-bulk-case tarih tüketicilerinin TEK kaynağı:
// bcTarihIpucuGuncelle / bcPlanRender / _bcTkBaslangic / submitBulkCase.
/**
 * Global `_bcTarihIso` değişkeninin geçerli bir ISO 8601 tarih formatı (YYYY-MM-DD) olup olmadığını kontrol eder ve geçerli ise tarihi döndürür, değilse boş string döndürür.
 * @returns {string} Geçerli bir tarih stringi veya boş string.
 */
function bcTarihDeger(){
  const iso = globalThis._bcTarihIso;
  return (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso)) ? iso : '';
}

// Kanonik yazma — butun GÖRÜNENİ ('📅 DD.MM.YYYY'; W21: alan TEK BUTON) ve
// kanonik ISO AYNI ANDA yazılır; geçersiz/boş ISO → etiket '📅 Tarih seç' +
// kanonik boş (yarım durum imkânsız). İpucu/plan tazeleme çağıranın işi
// (tek sorumluluk).
/**
 * ISO 8601 tarih formatındaki bir stringi alır, gösterim formatına dönüştürür ve
 * sayfa üzerindeki 'bc-tarih' elementini günceller.
 * @param {string} iso ISO 8601 formatında bir tarih stringi.
 * @returns {void}
 */
function bcTarihYaz(iso){
  const gosterim = bcIsoTrGoster(iso);
  globalThis._bcTarihIso = gosterim ? String(iso) : '';
  const tEl = g('bc-tarih');
  if(tEl){
    tEl.textContent = gosterim ? '📅 ' + gosterim : '📅 Tarih seç';
    tEl.dataset.iso = globalThis._bcTarihIso;
  }
}

// Tek-seçim takvim seçimi — SAF (bcTakvimSecimEkle kardeşi; seçim DEĞİŞTİRİR,
// toggle YOK). Sınırlar: min = bugun, maks = bugun+365 (başlangıç bir yıldan
// ileri planlanamaz). Red: { ok:false, secim: dokunulmamış, mesaj } — UI toast.
// UTC aritmetik (_bcUtcGun) — yerel saat dilimi sınırı 1 güne kaydıramaz.
/**
 * Verilen seçim, ISO tarih ve bugün tarihi parametrelerini alarak tarih geçerliliğini kontrol eder.
 * Bugün tarihi hesaplanamazsa, tarih geçersizse, geçmiş tarih seçilirse veya 365 gün ötesi tarih seçilirse hata döner.
 * Aksi takdirde seçilen tarihi string olarak döndürür.
 * @param {any} secim Seçim değeri.
 * @param {string} tarihISO ISO formatında tarih stringi.
 * @param {string} bugunStr Bugünün ISO formatındaki tarih stringi.
 * @returns {Object} İşlem sonucu içeren {ok, secim, mesaj} objesi.
 */
function bcTarihSecimEkle(secim, tarihISO, bugunStr){
  const bugunGun = _bcUtcGun(bugunStr);
  const isoGun = _bcUtcGun(tarihISO);
  if(bugunGun === null) return { ok: false, secim: secim || null, mesaj: '⚠️ Bugün tarihi hesaplanamadı' };
  if(isoGun === null) return { ok: false, secim: secim || null, mesaj: '⚠️ Geçersiz tarih' };
  if(isoGun < bugunGun) return { ok: false, secim: secim || null, mesaj: 'Geçmiş tarih seçilemez' };
  if(isoGun - bugunGun > 365){
    const sonISO = new Date((bugunGun + 365) * 86400000).toISOString().slice(0, 10);
    return { ok: false, secim: secim || null, mesaj: '⚠️ En fazla 365 gün ileri seçilebilir (son gün: ' + bcIsoTrGoster(sonISO) + ')' };
  }
  return { ok: true, secim: String(tarihISO), mesaj: null };
}

// ── TOPLU VAKA MANUEL TEDAVİ PLANI (V1.1 → V2.1 GÜN KARTLARI) ─────────
// V2.1 (sahibe beyin fırtınası, 2026-09-06): plan editörü m-sablon builder
// + seans planlayıcı diline taşındı — ÜST ÜSTE KATLANABİLİR GÜN KARTLARI
// (boşluklu "Başlangıçtan gün" № girişi + takvimden gün ekleme) ve SEANS
// GRUP DİLİ (bir günde çoklu seans; her seansın kendi saati; aynı ilaç
// farklı seanslarda geçerli). Eski gün sekmeleri + gün saati + düz ilaç
// listesi KALDIRILDI; ilaç seçimi artık her gün kartının içindeki
// "＋ Bu güne seans ekle" formunda (caseSeansEkleFormAc/sablonSeansAc
// dili: saat girişi + HIZLI_SAATLER çipleri + gruplu cdf-chk listesi +
// doz satırları + [Seansı Ekle]; form AÇIK kalır — seans A/B akışı).
// Gün kopyalama İKİSİ BİRDEN: [+ Gün ▾] → 'Önceki günden' menü öğesi ve
// kart altı '📋 Günü Kopyala → Gün № [Uygula]'.
//
// Plan state:
//   globalThis._bcGunler → [{gun: <int 1..31>, seanslar: [{saat:'HH:MM',
//     ilaclar: {<drugId>: {name, dose, unit, route, legacy, stock_id}}}]}]
//   — 'gun' ARTIK KULLANICI SEÇİMİDİR (boşluklu plan 1,5 geçerli —
//   m-sablon builder offset dilinin bc uyarlaması; silme DİĞER
//   numaraları KORUR, renumber yok). Dizi ASC sıralı tutulur; kalem
//   [Seansı Ekle] onayıyla state'e yazılır (draft değil).
//   globalThis._bcAktifGunCard → number|null (açık gün kartı)
//   globalThis._bcSeansFormGun → number|null (açık "＋ seans ekle" formu)
//
// RPC v4 sözleşmesi DEVAM (gün-keyed p_items) ama saat düzlemi değişti:
//   [{gun: 1..31, kalemler: [{drug_product_id, stok_id, dose>0, unit,
//   route?, saat}]}] — kalem.saat HER ZAMAN seans saatidir (aynı ilacın
//   A/B seansları sunucuda ayrı planned_time'lı uygulamalara düşer);
//   gün-düzlemi 'saat' alanı GÖNDERİLMEZ. p_items ile p_sablon_id
//   birbirini dışlar (karşılıklı dışlama UI'da birebir korunur).
// acilan[i].manuel = {gun_sayisi, seans_sayisi} — submit akışı değişmedi.

// ═══ V2.1 SAF BİRİMLER (DOM'suz — vaka-toplu-ac.test.js yeşil kilidi) ═══

// Gün № düzenleme doğrulaması: tam sayı 1..31 + mevcut başka günle
// çakışmama (gi = düzenlenen günün index'i — kendisiyle çakışma sayılmaz).
// Başarısızlık mesajları builder diliyle birebir: aralık + teklik.
/**
 * Belirtilen gün numarası (1-31 arası tam sayı) için kontrol yapar ve aynı gün içinde başka bir seans olup olmadığını doğrular.
 * @param {Array} gunler Kontrol edilecek seansların bulunduğu dizi.
 * @param {number} gi Kontrol edilecek seansın dizi içindeki indeks.
 * @param {number} yeniGun Kontrol edilecek yeni gün numarası.
 * @returns {Object} { ok: boolean, mesaj: string|null } içeren bir nesne.
 */
function bcGunNoKontrol(gunler, gi, yeniGun){
  const n = Number(yeniGun);
  if(!Number.isInteger(n) || n < 1 || n > 31) return { ok: false, mesaj: 'Gün 1-31 aralığında bir tam sayı olmalı' };
  if((gunler || []).some((g, i) => i !== gi && g.gun === n)) return { ok: false, mesaj: 'Aynı gün zaten var; seansları o günün altında toplayın' };
  return { ok: true, mesaj: null };
}

// Gün kopyalama saf özü — V2.2.1 (W14) ÇOKLU hedef çekirdeği (sahibe onayı
// 'tek tek useless'): kaynak günün seansları HER hedefe kopyalanır. Var olan
// hedef günün seansları DEĞİŞİR (№ degisti[]'ye), olmayan gün OLUŞTURULUR
// (№ olusturuldu[]'ya). Sonuç ASC sıralı YENİ dizidir — girdi MUTASYONLANMAZ;
// her hedefe AYRI deep-copy (hedefler arası paylaşımlı dizi yok). Geçersiz
// girdi → null: kaynak yok, hedefler boş/null, hedef===kaynak, hedefler
// tekrarlı, herhangi hedef 1..31 dışı veya ondalık (bcGunNoKontrol aralığı).
// Boş seanslı kaynak da kopyalanır (saf semantiği total; boş-kaynak UI
// politikası bcGunKopyalaUygula'da).
/**
 * Kaynak günde tanımlı seansları, verilen hedef gün(ler)e kopyalar; hedef günün mevcut kaydını güncelleyip olmayan günleri yeni kayıt olarak ekler.
 * @param {Array} gunler - Her elemanı { gun, seanslar } biçiminde olan gün kayıtları dizisi.
 * @param {number} kaynakGun - Seansların kopyalanacağı kaynak gün numarası.
 * @param {Array} hedefler - Seansların kopyalanacağı hedef gün numaralarının dizisi.
 * @returns {Object|null} Başarılıysa { gunler, degisti, olusturuldu } nesnesini; geçersiz girdi durumunda null döndürür.
 */
function bcGunKopyalaCoklu(gunler, kaynakGun, hedefler){
  const liste = gunler || [];
  const src = liste.find(g => g.gun === kaynakGun);
  const hedefDizi = Array.isArray(hedefler) ? hedefler.map(Number) : null;
  if(!src || !hedefDizi || !hedefDizi.length) return null;
  const aralikta = hedefDizi.every(h => Number.isInteger(h) && h >= 1 && h <= 31 && h !== kaynakGun);
  const unique = new Set(hedefDizi).size === hedefDizi.length;
  if(!aralikta || !unique) return null;
  const degisti = hedefDizi.filter(h => liste.some(g => g.gun === h));
  const olusturuldu = hedefDizi.filter(h => !liste.some(g => g.gun === h));
  const yeni = liste
    .filter(g => !hedefDizi.includes(g.gun))
    .concat(hedefDizi.map(h => ({ gun: h, seanslar: JSON.parse(JSON.stringify(src.seanslar || [])) })))
    .sort((a, b) => a.gun - b.gun);
  return { gunler: yeni, degisti, olusturuldu };
}

// W11 TEK-hedef kopyalama — sözleşme KORUNUR ({gunler, olusturuldu:boolean}),
// artık bcGunKopyalaCoklu çekirdeğine TEK-ELEMANLI delege olur (bilinçli
// V2.2.1 adaptasyonu: iç şekil {gunler, degisti, olusturuldu} → dış boolean;
// '📋 Önceki günden' menü yolu dahil tüm kopyalamalar tek çekirdekte).
/**
 * Verilen gün listesindeki kayıtları, kaynak günden hedef güne kopyalar ve sonucu döndürür.
 * @param {Array} gunler Kopyalanacak kayıtların bulunduğu gün listesi.
 * @param {string} kaynakGun Kaynak olarak alınacak gün.
 * @param {string} hedefGun Kayıtların kopyalanacağı hedef gün.
 * @returns {Object|null} Kopyalama işlemi başarılıysa { gunler, olusturuldu } içeren nesne, başarısızysa null.
 */
function bcGunKopyala(gunler, kaynakGun, hedefGun){
  const r = bcGunKopyalaCoklu(gunler, kaynakGun, [hedefGun]);
  if(!r) return null;
  return { gunler: r.gunler, olusturuldu: r.olusturuldu.length > 0 };
}

// Takvimden gün ekleme saf özü: ISO tarih listesini başlangıç tarihine
// göre gün numaralarına çevirir. Başlangıçtan ÖNCEKİ tarihler
// filtrelenir; dedupe + ASC; gün = UTC gün farkı + 1. Başlangıç
// geçersizse [] (TZ-safe aritmetik — _bcUtcGun ile, new Date(string) yok).
/**
 * Verilen tarih dizisinden, başlangıç tarihinden (veya o tarihten sonra) gelen ve benzersiz günleri alır.
 * Başlangıç tarihi geçersizse boş dizi döndürür.
 * @param {Array} dates İşlenecek tarih dizisi.
 * @param {string} startDateStr Başlangıç tarihi için string formatındaki değer.
 * @returns {Array} Başlangıç tarihinden itibaren geçen gün sayılarını içeren dizi.
 */
function bcTakvimdenGunler(dates, startDateStr){
  const bas = _bcUtcGun(startDateStr);
  if(bas === null) return [];
  return [...new Set(dates || [])]
    .map(d => ({ d, g: _bcUtcGun(d) }))
    .filter(x => x.g !== null && x.g >= bas)
    .sort((a, b) => a.g - b.g)
    .map(x => x.g - bas + 1);
}

// Gün kartı başlık tarihi: bc-tarih + (gun-1) → 'GG AyUzun'. bc-tarih
// boşsa bugün (NULL=bugün sunucu kararıyla paralel). UTC aritmetik.
function _bcGunTarihEtiketi(gun, tarihStr){
  const p = String(tarihStr || '').split('-').map(Number);
  const bas = (p.length === 3 && p.every(x => Number.isFinite(x))) ? p : bugun().split('-').map(Number);
  const d = new Date(Date.UTC(bas[0], bas[1] - 1, bas[2] + (Number(gun) || 1) - 1));
  return String(d.getUTCDate()).padStart(2, '0') + ' ' + d.toLocaleString('tr-TR', { month: 'long', timeZone: 'UTC' });
}

// ═══ V2.1 GÜN KARTLARI — RENDER (m-sablon builder _renderSablonBuilder
// dili: üst üste katlanabilir kartlar, son kart açık) ═══

// Planı bc-plan-gunler'e çizer. Başlık tarihleri bc-tarih'ten HESAPLANIR
// (Gün N = tarih + N−1) — tarih veya gün № her değiştiğinde yeniden çizilir.
/**
 * 'bc-plan-gunler' kutusunu alıp içine gün kartlarını oluşturarak yerleştirir, etiket butonunu günceller ve şablon özetini canlıya alır.
 * @returns {void} Hiçbir değer döndürmez.
 */
function bcPlanRender(){
  const kutu = g('bc-plan-gunler');
  if(!kutu) return;
  const gunler = globalThis._bcGunler || [];
  const tarihStr = bcTarihDeger() || bugun();
  kutu.innerHTML = gunler.map(gn => _bcGunKartiHtml(gn, tarihStr)).join('');
  bcButonEtiketi();
  bcSablonKaydetOzetGuncelle(); // V2.2.2 — şablon mini-formu özeti canlı
}

// Tek gün kartı html'i — başlık '▾/▸ Gün N · GG Ay' + seans sayacı + 🗑
// (silme diğer gün № KORUR); gövdede 'Başlangıçtan gün' № girişi
// (bc-gno-<gun>, 1..31), seans blokları (⏰ Seans · SS:DD + kalem satırları),
// katlı '＋ Bu güne seans ekle' formu ve V2.2.1 ÇOKLU kopyalama alanı
// (bc-gkopya-toggle başlığı → bc-gkopya-alan-<gun>: diğer günlere
// .ek-chip işaret çipleri + '+№ ekle' + ✅ Uygula).
/**
 * Belirtilen gün numarasına ait kart HTML'ini oluşturur. Günün aktif olup olmadığını kontrol eder, seans ve ilaç sayılarını hesaplar, seans ekleme ve gün kopyalama arayüzünü oluşturur.
 * @param {Object} gn Gün bilgilerini içeren nesne (gun, seanslar vb. özelliklere sahip).
 * @param {string} tarihStr Tarih etiketi için kullanılacak string.
 * @returns {string} Gün kartının HTML yapısını içeren string.
 */
function _bcGunKartiHtml(gn, tarihStr){
  const gun = gn.gun;
  const seanslar = gn.seanslar || [];
  const ilacSayi = seanslar.reduce((n, s) => n + Object.keys(s.ilaclar || {}).length, 0);
  const acik = globalThis._bcAktifGunCard === gun;
  const kopyaAcik = globalThis._bcKopyaAcikGun === gun;
  return `
  <div style="margin:6px 0;padding:8px 10px;background:var(--card);border:1px solid var(--card3);border-radius:8px">
    <div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer" data-action="bc-gun-toggle" data-gun="${gun}">
      <strong style="font-size:.82rem">${acik ? '▾' : '▸'} Gün ${gun} · ${escAttr(_bcGunTarihEtiketi(gun, tarihStr))}</strong>
      <span style="font-size:.72rem;color:var(--ink2);display:flex;align-items:center;gap:2px">
        <span id="bc-gsayac-${gun}">${seanslar.length} seans · ${ilacSayi} ilaç</span>
        <button type="button" data-action="bc-gun-sil" data-gun="${gun}" title="Günü sil (diğer gün numaraları korunur)" style="background:none;border:none;color:var(--red);cursor:pointer">🗑️</button>
      </span>
    </div>
    <div id="bc-ggovde-${gun}" style="display:${acik ? 'block' : 'none'};margin-top:6px">
      <label style="display:flex;align-items:center;gap:7px;font-size:.76rem;color:var(--ink2);margin:4px 0 7px">Başlangıçtan gün
        <input id="bc-gno-${gun}" class="fi" type="number" min="1" max="31" step="1" value="${gun}" data-change="bc-gun-no" data-gun="${gun}" style="width:75px;margin:0;padding:5px 7px"></label>
      <div id="bc-gseanslar-${gun}">${_bcSeansHtml(gn)}</div>
      <button type="button" class="btn-sm" data-action="bc-seans-form-ac" data-gun="${gun}" style="margin-top:4px;font-size:.78rem;font-weight:700;padding:7px 12px;background:rgba(42,107,181,.1);color:var(--blue);border:1px dashed rgba(42,107,181,.4);border-radius:7px;cursor:pointer;width:100%">＋ Bu güne seans ekle</button>
      <div id="bc-gseansform-${gun}">${globalThis._bcSeansFormGun === gun ? _bcSeansFormHtml(gun) : ''}</div>
      <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--card3);font-size:.74rem;color:var(--ink2)">
        <div data-action="bc-gun-kopya-toggle" data-gun="${gun}" style="display:flex;align-items:center;gap:5px;cursor:pointer">
          <span>📋 Bu günü şu günlere kopyala ${kopyaAcik ? '▾' : '▸'}</span>
        </div>
        <div id="bc-gkopya-alan-${gun}" style="display:${kopyaAcik ? 'block' : 'none'};margin-top:6px">
          <div id="bc-gkopya-chips-${gun}" style="display:flex;flex-wrap:wrap;gap:5px;align-items:center">${_bcKopyaChipsHtml(gun)}</div>
          <div style="display:flex;align-items:center;gap:5px;margin-top:6px;flex-wrap:wrap">
            <span style="white-space:nowrap">+№</span>
            <input id="bc-gkopya-no-${gun}" class="fi" type="number" min="1" max="31" placeholder="örn. ${gun + 1}" style="width:64px;margin:0;padding:4px 7px">
            <button type="button" class="ek-chip" data-action="bc-gun-kopya-ekle" data-gun="${gun}" style="font-weight:700">ekle</button>
            <span style="flex:1"></span>
            <button type="button" class="btn-sm" data-action="bc-gun-kopyala" data-gun="${gun}" style="font-weight:700;padding:6px 11px;background:rgba(78,154,42,.12);color:var(--green);border:1px solid rgba(78,154,42,.35);border-radius:7px;cursor:pointer">✅ Uygula</button>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

// V2.2.1 — çoklu kopyalama hedef çipleri: KAYNAK DIŞI her mevcut gün için
// bir .ek-chip (HIZLI_SAATLER çip dili; işaret = .aktif, bc-gun-kopya-chip
// delege toggle'ı). '+№ ekle' yeni çipleri bu kapsayıcıya ekler.
/**
 * Verilen gün adını içeren kayıtları filtreleyip, kalan kayıtlar için kopyalama butonları oluşturan HTML string'i döndürür.
 * @param {string} gun Filtreleme işlemi için kullanılacak gün adı.
 * @returns {string} Kopyalama butonlarının HTML kodundan oluşan string.
 */
function _bcKopyaChipsHtml(gun){
  return (globalThis._bcGunler || [])
    .filter(g => g.gun !== gun)
    .map(g => `<button type="button" class="ek-chip" data-action="bc-gun-kopya-chip" data-gun="${gun}" data-hedef="${g.gun}">Gün ${g.gun}</button>`)
    .join('');
}

// Bir günün seans blokları — '⏰ Seans · SS:DD' başlığı + 🗑 seans; kalem
// satırları '💊 <ad> <doz> <birim> · <yol> 🗑'. Aynı ilaç farklı seanslarda
// (farklı saat) GEÇERLİ — saat-grup dilinin özü.
/**
 * Belirtilen gün için seansları ve her seansın ilaçlarını HTML div yapısında listeler.
 * Her seans için saat bilgisi, seansı silme butonu ve varsa ilaçların detayları (ad, doz, birim, uygulama yolu) gösterilir.
 * İlaç bulunmayan seanslar için uyarı mesajı gösterilir.
 * @param {Object} gn Gün bilgisi ve seanslar dizisi içeren nesne.
 * @returns {string} Seanslar ve ilaçları içeren HTML string.
 */
function _bcSeansHtml(gn){
  const gun = gn.gun;
  return (gn.seanslar || []).map((s, si) => `
    <div style="border:1px solid var(--card3);border-radius:8px;padding:6px 8px;margin-bottom:5px;background:var(--card2)">
      <div style="display:flex;align-items:center;gap:8px">
        <strong style="font-size:.78rem;color:var(--ink2)">⏰ Seans · ${escAttr(s.saat)}</strong>
        <button type="button" data-action="bc-seans-sil" data-gun="${gun}" data-si="${si}" title="Seansı sil" style="margin-left:auto;background:none;border:none;color:var(--red);cursor:pointer">🗑️</button>
      </div>
      ${(s.ilaclar && Object.keys(s.ilaclar).length) ? Object.keys(s.ilaclar).map(id => {
        const k = s.ilaclar[id] || {};
        return `<div style="display:flex;align-items:center;gap:8px;padding:3px 0 3px 6px;font-size:.78rem">
          <span style="flex:1">💊 ${escAttr(k.name || id)} <span style="color:var(--ink3);font-size:.7rem">${escAttr(k.dose)} ${escAttr(k.unit)}${k.route ? ' · ' + escAttr(k.route) : ''}</span></span>
          <button type="button" data-action="bc-kalem-sil" data-gun="${gun}" data-si="${si}" data-id="${escAttr(id)}" title="Kalemi çıkar" style="background:none;border:none;color:var(--red);cursor:pointer">🗑️</button>
        </div>`;
      }).join('') : '<div style="font-size:.72rem;color:var(--ink3);padding:2px 0 2px 6px">Bu seansta ilaç yok</div>'}
    </div>`).join('');
}

// Cerrahi tazeleme: [Seansı Ekle] sonrası KARTI baştan kurmadan seans
// listesini + başlık sayacını günceller — açık seans formunun draft'ı
// (işaretli kutular + doz girişleri) KORUNUR, yalnız saat sıfırlanır
// (seans A → saat değiştir → seans B akışı).
/**
 * Belirtilen günün seanslarını bulup ilgili kutuya HTML içeriği yerleştirir ve seans sayısını ile ilaç sayısını gösterir.
 * @param {string} gun İşlem yapılacak gün adı.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function _bcSeanslariCiz(gun){
  const gunObj = (globalThis._bcGunler || []).find(g => g.gun === gun);
  const kutu = g('bc-gseanslar-' + gun);
  if(!gunObj || !kutu) return;
  kutu.innerHTML = _bcSeansHtml(gunObj);
  const seanslar = gunObj.seanslar || [];
  const ilacSayi = seanslar.reduce((n, s) => n + Object.keys(s.ilaclar || {}).length, 0);
  const sayac = g('bc-gsayac-' + gun);
  if(sayac) sayac.textContent = seanslar.length + ' seans · ' + ilacSayi + ' ilaç';
}

// Katlı '＋ seans ekle' formu — sablonSeansAc/caseSeansEkleFormAc dili:
// saat girişi (varsayılan 09:00) + HIZLI_SAATLER çipleri + gruplu ilaç
// checkbox listesi + doz satırları + [Seansı Ekle]/Vazgeç.
/**
 * Belirtilen gün için saat seçimi, ilaç grupları ve doz girişi içeren bir seans formu HTML yapısı döndürür.
 * @param {string} gun Seçilecek seansın tarihi.
 * @returns {string} Seans formunu oluşturan HTML string.
 */
function _bcSeansFormHtml(gun){
  return `
  <div style="border:1px dashed var(--card3);border-radius:10px;padding:10px;margin-top:6px;background:var(--card2)">
    <div style="font-size:.62rem;font-weight:800;color:var(--ink3);text-transform:uppercase;margin-bottom:6px">⏰ Yeni Seans — Saat</div>
    <div style="margin-bottom:8px">${saatAlaniHtml('bc-gsaat', { deger: '09:00' })}</div>
    <div style="font-size:.62rem;font-weight:800;color:var(--ink3);text-transform:uppercase;margin-bottom:6px">İlaç Seç (çoklu — bu saatte uygulanacak)</div>
    <div style="max-height:200px;overflow-y:auto;background:var(--card);border-radius:8px;padding:8px;margin-bottom:8px;border:1px solid var(--card3)">${_bcSeansDrugGruplariHtml()}</div>
    <div id="bc-sdoz-alani" style="display:none">
      <div style="font-size:.62rem;font-weight:800;color:var(--ink3);text-transform:uppercase;margin-bottom:6px">Seçili İlaçlar — Doz Gir</div>
      <div id="bc-sdoz-satirlar"></div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px">
      <button type="button" class="btn-sm" data-action="bc-seans-ekle" data-gun="${gun}" style="background:var(--green);color:#fff;border:none;border-radius:7px;padding:9px;font-weight:700;cursor:pointer">＋ Seansı Ekle</button>
      <button type="button" class="btn-sm" data-action="bc-seans-vazgec" style="background:var(--card3);border:none;border-radius:7px;padding:9px;cursor:pointer">Vazgeç</button>
    </div>
  </div>`;
}

// Seans formunun gruplu ilaç listesi — bcIlacListesiRender dilinin
// (caseDrugFormAc aynası) seans formu uyarlaması: bc-schk checkbox'ları,
// stok renkli kalan, etken madde satırı.
/**
 * İlaç önbelleğindeki ilaçları isimlerine göre alfabetik sıralayarak gruplar halinde HTML etiketleri döndürür.
 * Her grup başlığı altında, stok durumu (guncel) ve birim bilgisi içeren checkbox'lı ilaç satırlarını oluşturur.
 * Stok durumu kırmızı (<=0), turuncu (<=10) veya yeşil (>10) olarak renklendirilir; stok yoksa gri yazılır.
 * @returns {string} Gruplanmış ilaç satırlarından oluşan HTML string'i veya stok yoksa gösterilecek mesaj.
 */
function _bcSeansDrugGruplariHtml(){
  const cache = _drugsCache || [];
  const groups = {};
  [...cache].sort((a, b) => a.name.localeCompare(b.name, 'tr')).forEach(d => {
    const grp = d.group_name || 'Diger';
    (groups[grp] = groups[grp] || []).push(d);
  });
  return Object.keys(groups).sort((a, b) => a.localeCompare(b, 'tr', { sensitivity: 'base' })).map(grp => {
    const items = groups[grp].map(d => {
      const stokClrPos = d.guncel <= 0 ? 'var(--red)' : d.guncel <= 10 ? 'var(--amber)' : 'var(--green)';
      const stokClr = d.guncel === null ? 'var(--ink3)' : stokClrPos;
      const stokTxt = d.guncel !== null ? d.guncel.toFixed(1) + ' ' + d.birim : 'stok yok';
      const nm = d.name.replace(/"/g, '&quot;');
      const rt = (d.default_route || 'IM').split(' ')[0];
      return '<label class="bc-ilac-satir" style="display:flex;align-items:center;gap:8px;padding:5px 2px;cursor:pointer">' +
        '<input type="checkbox" class="bc-schk" data-id="' + d.id + '" data-name="' + nm + '" data-unit="' + (d.default_unit || d.birim || 'ml') + '" data-route="' + rt + '" data-legacy="' + (d._legacy || false) + '"' +
        ' onchange="bcSeansChkChange(this)" style="width:18px;height:18px;accent-color:var(--green);flex-shrink:0;cursor:pointer">' +
        '<div style="flex:1;min-width:0"><div style="font-size:.82rem;font-weight:600;color:var(--ink)">' + d.name + '</div>' +
        (d.active_ingredient ? '<div style="font-size:.65rem;color:var(--ink3)">' + d.active_ingredient + '</div>' : '') +
        '</div><span style="font-size:.72rem;font-weight:700;color:' + stokClr + ';flex-shrink:0">' + stokTxt + '</span></label>';
    }).join('');
    return '<div class="bc-ilac-grup" style="margin-bottom:8px"><div style="font-size:.65rem;font-weight:800;color:var(--ink3);text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px;padding:3px 0;border-bottom:1px solid var(--card3)">' + grp + '</div>' + items + '</div>';
  }).join('') || '<div style="color:var(--ink3);font-size:.78rem;padding:8px">Stokta ilaç yok</div>';
}

// ═══ V2.1 [+ Gün ▾] MENÜSÜ ═══

/**
 * 'bc-gun-ekle-menu' ID'li menü elemanını bulup, mevcut görünüm durumunu tersine çevirerek (görünürse gizler, gizliyse gösterir) günceller.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcGunEkleMenuToggle(){
  const menu = g('bc-gun-ekle-menu');
  if(menu) menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
}
/**
 * 'bc-gun-ekle-menu' ID'li menü elemanını bulup varsa ekran dışına çıkarır.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcGunEkleMenuKapat(){
  const menu = g('bc-gun-ekle-menu');
  if(menu) menu.style.display = 'none';
}

// ═══ V2.2.2 (W16) 💾 PLANI ŞABLON OLARAK KAYDET ═══
// Plan başlığındaki '💾 Şablon Kaydet' (bc-sablon-kaydet-toggle) W14 kopya
// alanı deseninde satır-içi katlanır mini-form açar. Kayıt, şablon
// builder'ının (sablonKaydet ui.js:4522) RPC sözleşmesini kullanır
// (tedavi_sablon_kaydet); modal + plan AÇIK KALIR — devam düzenleme
// (sahip kararı P3). V2.3 (W18): tohumlama kutusu işaretliyse tohumlama
// planı da ŞABLONA kaydedilir (bcSablonTohumPayload).

/**
 * 'bc-sablon-kaydet-alan' elementini gösterir veya gizler; gösteriliyorsa hazırlama fonksiyonunu çağırır.
 * @returns {void}
 */
function bcSablonKaydetToggle(){
  const alan = g('bc-sablon-kaydet-alan');
  if(!alan) return;
  const aciliyor = alan.style.display !== 'block';
  alan.style.display = aciliyor ? 'block' : 'none';
  if(aciliyor) bcSablonKaydetHazirla();
}
/**
 * 'bc-sablon-kaydet-alan' kimlikli alanı gizleyerek şablon kaydetme penceresini kapatır.
 * @returns {void} Değer döndürmez.
 */
function bcSablonKaydetKapat(){
  const alan = g('bc-sablon-kaydet-alan');
  if(alan) alan.style.display = 'none';
}

// Form açılışında placeholder + özet: placeholder '<HastalıkAdı> — N gün'
// (hastalık seçiliyken); özet satırı bcSablonOzetMetni canlı değeri.
/**
 * Kayıt formundaki hastalık seçeneğinden (varsa) metin ve gün sayısı bilgisi alarak
 * şablon adı placeholder'ını günceller ve özet güncelleme fonksiyonunu tetikler.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcSablonKaydetHazirla(){
  const adEl = g('bc-sablon-kaydet-ad');
  if(adEl){
    const sel = g('bc-disease-id');
    const opt = (sel && sel.selectedOptions) ? sel.selectedOptions[0] : null;
    const hastalik = ((opt && opt.textContent) || '').trim();
    adEl.placeholder = hastalik
      ? hastalik + ' — ' + (globalThis._bcGunler || []).length + ' gün'
      : 'Şablon adı';
  }
  bcSablonKaydetOzetGuncelle();
}

// Özet satırı tazeleme — plan her değiştiğinde (bcPlanRender) form açıksa
// canlı kalır.
/**
 * 'bc-sablon-kaydet-alan' alanı görünürse 'bc-sablon-kaydet-ozet' elementine
 * globalThis._bcGunler dizisinden oluşturulan özet metnini ayarlar.
 * @returns {void}
 */
function bcSablonKaydetOzetGuncelle(){
  const alan = g('bc-sablon-kaydet-alan');
  if(!alan || alan.style.display !== 'block') return;
  const ozet = g('bc-sablon-kaydet-ozet');
  if(ozet) ozet.textContent = bcSablonOzetMetni(globalThis._bcGunler || []);
}

/**
 * Hastalık seçimi, şablon adı ve seans kalemleri doğrulandıktan sonra toplu vaka planından şablon kaydedilir.
 * Tohumlama planı (eğer işaretliyse) ve plan offset bilgisi payload'a eklenir.
 * Kayıt başarılı olduğunda ilgili tablolara pull işlemi yapılır ve şablon listesi yenilenir.
 * @returns {Promise<void>} Şablon kaydedilme işlemi tamamlandığında veya hata oluştuğunda Promise.
 * @rpc tedavi_sablon_kaydet
 * @tablo sablon_hastalik_eslem (tazeleme), tedavi_sablonu_kalem (tazeleme), tedavi_sablonu (tazeleme)
 */
async function bcSablonKaydet(){
  const diseaseId = v('bc-disease-id');
  if(!diseaseId){ toast('⚠️ Önce hastalık seçin', true); return; }
  const ad = (g('bc-sablon-kaydet-ad')?.value || '').trim();
  if(!ad){ toast('⚠️ Şablon adı girin', true); return; }
  // Plan toplayıcı hataları (doz/birim/seanssız gün) önce raporlanır —
  // geçersiz kalem şablona YAZILMAZ (bcGunlardenItems dilinin aynısı).
  const sec = bcGunlardenItems();
  if(sec.hatalar.length){ toast('⚠️ ' + sec.hatalar[0], true); return; }
  if(!sec.items.length){ toast('⚠️ En az bir seans ekleyin', true); return; }
  const kalemler = bcSablonKalemleriOlustur(globalThis._bcGunler || []);
  if(!kalemler.length){ toast('⚠️ En az bir seans ekleyin', true); return; }
  // V2.3 (W18) — şablona tohumlama: kutu işaretliyse tohumlama_plani
  // {gun_ofset, planned_time} payload'a EKLENİR. W19 (root E2E): kapı YALNIZ
  // checkbox'a bakar — şablon kaydı bir protokol tanımıdır, hayvan
  // seçiminden bağımsız; 🐄 bloğunun disabled görünümü YALNIZ submit yolunu
  // ilgilendirir (eski blok-aktif kapısı hayvan boşken kaydı NULL'a
  // düşürüyordu). Kapalıysa anahtar GÖNDERİLMEZ (sablonKaydet ui.js
  // konvansiyonu — jsonb 'null' normalize dili). Şablon semantiği: plan
  // tarihi = vaka start_date + gun_ofset — 'Kaç gün sonra' ile aynı dil.
  const tohumIste = !!g('bc-tohum')?.checked;
  if(tohumIste && saatYarimMi('bc-tohum-saat')) return;
  const tohumPayload = bcSablonTohumPayload(tohumIste, v('bc-tohum-gun'), v('bc-tohum-saat'));
  const kayitPayload = { kalemler };
  if(tohumPayload) kayitPayload.tohumlama_plani = tohumPayload;
  try{
    // sablonKaydet (ui.js:4522) payload biçimi birebir; p_id null = yeni
    // şablon. gun_no plan № AS-IS (boşluk korunur — W15 RPC sözleşmesi).
    await rpc('tedavi_sablon_kaydet', {
      p_id: null,
      p_ad: ad,
      p_aciklama: 'Toplu vaka planından kaydedildi',
      p_disease_ids: [diseaseId],
      p_kalemler: kayitPayload,
    });
    // Şablon pull seti sablonKaydet ile aynı (RPC-WRITE-01 konvansiyonu);
    // pull hatası kaydı maskelemesin — kayıt başarılı, akış sürer.
    await pullTables(['tedavi_sablonu','sablon_hastalik_eslem','tedavi_sablonu_kalem']).catch(console.warn);
    bcSablonKaydetKapat();
    toast('💾 Şablon kaydedildi: ' + ad);
    // Şablon radio listesi tazelenir — yeni şablon seçilebilir olur
    // (modal + plan açık kalır; _renderSablonSecim seçim state'ini sıfırlar).
    await _renderSablonSecim(diseaseId, 'bc-sablon-list', 'bc');
  }catch(e){
    toast('❌ ' + (e?.message || 'Şablon kaydedilemedi'), true);
  }
}

// ═══ V2.3 (W18) — 📂 ŞABLON YÜKLE (geri çağırma-düzenleme) ═══
// Kayıtlı şablonu plan editörüne YÜKLER: _bcGunler + tohumlama alanları
// şablondan kurulur, kullanıcı düzenleyip gönderir (gönderimde manuel plan
// yolu — p_items; şablon radyosu 'Şablonsuz'a çekilir). Şablon RADIO listesi
// (hızlı uygulama) DOKUNULMAZ kalır; bu alan AYRI bir geri çağırma yolu —
// sahibin 'şablon geri çağırma akışı' geri bildirimine cevap.

/**
 * Şablon yükleme alanını açıp kapatır; açılıyorsa şablon listesini yeniden oluşturur.
 * @returns {void}
 */
function bcSablonYukleToggle(){
  const alan = g('bc-sablon-yukle-alan');
  if(!alan) return;
  const aciliyor = alan.style.display !== 'block';
  alan.style.display = aciliyor ? 'block' : 'none';
  if(aciliyor) bcSablonYukleListeRender();
}
/**
 * 'bc-sablon-yukle-alan' ID'li alanı bulup varsa görünürliğini gizler.
 * @returns {void} Hiçbir değer döndürmez.
 */
function bcSablonYukleKapat(){
  const alan = g('bc-sablon-yukle-alan');
  if(alan) alan.style.display = 'none';
}

// Seçili hastalığa bağlı şablonları listeler — _renderSablonSecim veri
// kaynağının aynısı (sablon_hastalik_eslem + tedavi_sablonu +
// tedavi_sablonu_kalem, IndexedDB); satır: ad + 'N gün · M seans' + [Yükle].
/**
 * Seçili hastalığa bağlı tedavi şablonlarını IndexedDB'den çekip liste alanına gün, seans ve tohumlama bilgileriyle birlikte render eder; hastalık seçilmemişse ya da eşleşen şablon yoksa uygun bilgilendirme mesajı gösterir.
 * @returns {Promise<void>} Liste HTML'i oluşturulduktan sonra çözülen promise.
 */
async function bcSablonYukleListeRender(){
  const list = g('bc-sablon-yukle-list');
  if(!list) return;
  const diseaseId = v('bc-disease-id');
  if(!diseaseId){
    list.innerHTML = '<div style="font-size:.74rem;color:var(--ink3);padding:4px 0">Önce hastalık seçin — bu hastalığa bağlı şablonlar burada listelenir.</div>';
    return;
  }
  const eslem = (await idbGetAll('sablon_hastalik_eslem')).filter(e => e.disease_id === diseaseId);
  const sablonlar = await idbGetAll('tedavi_sablonu');
  const kalemler = await idbGetAll('tedavi_sablonu_kalem');
  const eslesen = eslem.map(e => sablonlar.find(s => s.id === e.sablon_id)).filter(Boolean);
  if(!eslesen.length){
    list.innerHTML = '<div style="font-size:.74rem;color:var(--ink3);padding:4px 0">Bu hastalık için kayıtlı şablon yok.</div>';
    return;
  }
  list.innerHTML = eslesen.map(s => {
    const sk = kalemler.filter(k => k.sablon_id === s.id);
    const gun = new Set(sk.map(k => k.gun_no)).size;
    const tp = s.tohumlama_plani;
    const tohumVar = (tp && typeof tp === 'object' && tp.gun_ofset != null && tp.planned_time) ? ' · 🐄 tohumlama' : '';
    return '<div style="display:flex;align-items:center;gap:8px;padding:5px 0;font-size:.8rem;border-bottom:1px solid var(--card3)">' +
      '<span style="flex:1;min-width:0;font-weight:600;color:var(--ink)">' + esc(s.ad) +
      '<span style="color:var(--ink2);font-size:.72rem;font-weight:400"> — ' + gun + ' gün · ' + sk.length + ' seans' + tohumVar + '</span></span>' +
      '<button type="button" class="ek-chip" data-action="bc-sablon-yukle" data-sablon-id="' + escAttr(s.id) + '" style="font-weight:700;color:var(--blue);border-color:rgba(42,107,181,.4)">Yükle</button></div>';
  }).join('');
}

// [Yükle]: editörde kalem varsa ÖNCE onay (openConfirm, radyosuz — mevcut
// planın üzerine yazma uyarısı), sonra uygula; kalem yoksa doğrudan.
/**
 * Belirtilen kimliğe sahip tedavi şablonunu IndexedDB'den yükler; editörde ilaç içeren seanslar varsa kullanıcıya onay sorarak mevcut planın üzerine yazar, yoksa doğrudan uygular.
 * @param {string|number} sablonId - Yüklenecek tedavi şablonunun kimliği. Boşsa hiçbir işlem yapılmaz.
 * @returns {Promise<void>} İşlem tamamlandığında çözülen bir Promise; şablon bulunamazsa kullanıcıya uyarı gösterir ve hiçbir şey uygulamaz.
 */
async function bcSablonYukle(sablonId){
  if(!sablonId) return;
  const sablon = (await idbGetAll('tedavi_sablonu')).find(s => s.id === sablonId);
  if(!sablon){ toast('⚠️ Şablon bulunamadı', true); return; }
  const kalemler = (await idbGetAll('tedavi_sablonu_kalem')).filter(k => k.sablon_id === sablonId);
  const kalemVar = (globalThis._bcGunler || []).some(gn => (gn.seanslar || []).some(se => Object.keys(se.ilaclar || {}).length > 0));
  /**
   * Şablonu kalemlerle birlikte yükleyip uygulayan fonksiyonu çalıştırır.
   * @returns {*} Şablon yükleme ve uygulama işleminin sonucu.
   */
  const uygula = () => bcSablonYukleUygula(sablon, kalemler);
  if(kalemVar){
    openConfirm('⚠️ Mevcut plan değiştirilecek',
      '"' + sablon.ad + '" şablonu yüklendiğinde editördeki mevcut planın üzerine yazılır. Devam edilsin mi?',
      uygula);
    return;
  }
  await uygula();
}

// Uygulama: bcSablondenPlan saf çıktısıyla editör state'ini kur; tohum
// alanlarını şablondan ayarla; şablon radyosunu 'Şablonsuz'a çek (gönderim
// p_items yolu — karşılıklı dışlama); planı yeniden çiz. Boş şablon
// (yalnız tohumlama / kalemsiz) tek boş gün-1 kartıyla açılır.
/**
 * Verilen şablonu işleyerek plan oluşturur, global değişkenleri günceller,
 * tohumlama ayarlarını uygular ve şablonu uygular.
 * @param {Object} sablon İşlenecek şablon nesnesi.
 * @param {Array} kalemler Şablona eklenecek kalemler dizisi.
 * @returns {void}
 */
async function bcSablonYukleUygula(sablon, kalemler){
  const plan = bcSablondenPlan(Object.assign({}, sablon, { kalemler }), _drugsCache || []);
  globalThis._bcGunler = plan.gunler.length ? plan.gunler : [{ gun: 1, seanslar: [] }];
  globalThis._bcAktifGunCard = globalThis._bcGunler[0].gun;
  globalThis._bcSeansFormGun = null;
  globalThis._bcKopyaAcikGun = null;
  const tohumChkEl = g('bc-tohum');
  const tohumGunEl = g('bc-tohum-gun');
  if(tohumChkEl) tohumChkEl.checked = !!plan.tohumlama;
  if(plan.tohumlama){
    if(tohumGunEl) tohumGunEl.value = String(plan.tohumlama.gun_ofset);
    saatYaz('bc-tohum-saat', plan.tohumlama.planned_time);
  }
  bcSablonaDonustur(); // şablon radyosu → 'Şablonsuz' (gönderim p_items yolu)
  bcPlanRender();
  bcSablonYukleKapat();
  toast('📂 ' + sablon.ad + ' yüklendi — düzenleyip uygulayabilirsin');
}

// ＋ Boş gün: sıradaki ardışık № (maks+1 — builder sablonGunEkle dili).
/**
 * Mevcut gün listesindeki maksimum gün numarasını bulur, bir sonraki gün numarasını hesaplar,
 * bu yeni günü listeye ekler, listeyi gün numarasına göre sıralar ve aktif gün kartını günceller.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcGunEkleBos(){
  const gunler = globalThis._bcGunler || (globalThis._bcGunler = []);
  if(gunler.length >= 31){ toast('⚠️ En fazla 31 gün', true); return; }
  const yeni = gunler.reduce((m, g) => Math.max(m, g.gun), 0) + 1;
  gunler.push({ gun: yeni, seanslar: [] });
  gunler.sort((a, b) => a.gun - b.gun);
  globalThis._bcAktifGunCard = yeni;
  bcPlanRender();
}

// 📋 Önceki günden: açık kartın (yoksa en büyük №'lu günün) seanslarını
// taşıyan yeni gün — V2.2.1'de bcGunKopyalaCoklu çekirdeğine TEK hedefle
// delege (sıradaki yeni ordinal = maks+1).
/**
 * Aktif gün kartını (veya en yüksek günü) kaynak alarak bir sonraki günü ekler; 31 gün sınırını kontrol eder, kopyalama başarısızsa boş gün ekler, planı yeniden çizer ve toast bildirimi gösterir.
 * @returns {void}
 */
function bcGunEkleOncekiGunden(){
  const gunler = globalThis._bcGunler || (globalThis._bcGunler = []);
  if(gunler.length >= 31){ toast('⚠️ En fazla 31 gün', true); return; }
  const maks = gunler.reduce((m, g) => Math.max(m, g.gun), 0);
  const kaynakGun = (globalThis._bcAktifGunCard && gunler.some(g => g.gun === globalThis._bcAktifGunCard))
    ? globalThis._bcAktifGunCard : maks;
  const hedef = maks + 1;
  if(hedef > 31){ toast('⚠️ En fazla 31 gün', true); return; } // seyrek № taşması (boş gün 32 doğurmaz)
  const r = bcGunKopyalaCoklu(gunler, kaynakGun, [hedef]);
  if(!r){ bcGunEkleBos(); return; }
  globalThis._bcGunler = r.gunler;
  globalThis._bcAktifGunCard = hedef;
  bcPlanRender();
  toast('📋 Gün ' + kaynakGun + ' → Gün ' + hedef + ' (' + r.degisti.length + ' değişti, ' + r.olusturuldu.length + ' oluşturuldu)');
}

// ═══ V2.1 GÜN KARTI İŞLEMLERİ ═══

// Kart başlığı: tek kart açılır (builder gibi); açık karta tekrar dokunuş kapatır.
/**
 * Verilen silah ID'si ile aktif olan silah kartını değiştirir veya mevcut aktif silahı pasif yapar.
 * @param {string} gun Değiştirilecek veya aktif edilecek silahın ID'si.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcGunToggle(gun){
  globalThis._bcAktifGunCard = globalThis._bcAktifGunCard === gun ? null : gun;
  bcPlanRender();
}

// 🗑: gün kartını siler — DİĞER gün numaraları KORUNUR (boşluklu plan
// geçerlidir; renumber YOK). Son gün silinirse editör tek boş gün 1 ile
// devam eder. Silinen gün açıksa kart/form durumu temizlenir.
function bcGunSil(gun){
  const gunler = globalThis._bcGunler || [];
  const idx = gunler.findIndex(g => g.gun === gun);
  if(idx < 0) return;
  gunler.splice(idx, 1);
  if(!gunler.length) gunler.push({ gun: 1, seanslar: [] });
  if(globalThis._bcAktifGunCard === gun) globalThis._bcAktifGunCard = null;
  if(globalThis._bcSeansFormGun === gun) globalThis._bcSeansFormGun = null;
  bcPlanRender();
}

// 'Başlangıçtan gün' № değişimi (bc-gno-<gun>): doğrula (1..31 + teklik —
// değilse builder mesajı + revert), ASC yeniden sırala; başlık tarihleri
// yeni № ile yeniden hesaplanır (bcPlanRender).
/**
 * Verilen elementin 'gun' verisinden elde edilen eski gün değeri ile kontrol edilir,
 * geçerli değilse planı yeniden render eder; geçerliyse yeni gün değeri ile güncellenir,
 * sıralama yapılır ve ilgili global değişkenler güncellenerek plan yeniden render edilir.
 * @param {HTMLElement} el Güncellenecek gün elementini içeren DOM elementi.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcGunNoDegisti(el){
  const eskiGun = Number(el && el.dataset ? el.dataset.gun : NaN);
  const gunler = globalThis._bcGunler || [];
  const gi = gunler.findIndex(g => g.gun === eskiGun);
  if(gi < 0){ bcPlanRender(); return; }
  const kontrol = bcGunNoKontrol(gunler, gi, el.value);
  if(!kontrol.ok){ toast('⚠️ ' + kontrol.mesaj, true); bcPlanRender(); return; }
  const yeni = Number(el.value);
  gunler[gi].gun = yeni;
  gunler.sort((a, b) => a.gun - b.gun);
  if(globalThis._bcAktifGunCard === eskiGun) globalThis._bcAktifGunCard = yeni;
  if(globalThis._bcSeansFormGun === eskiGun) globalThis._bcSeansFormGun = yeni;
  bcPlanRender();
}

// V2.2.1 — kopyalama alanı aç/kapa ('📋 Bu günü şu günlere kopyala ▸/▾';
// kart başlığı ▾/▸ dili — tek alan açık, Uygula sonrası kapanır).
/**
 * Kopya açık gün durumunu verilen güne göre açıp kapatır ve planı yeniden render eder.
 * @param {*} gun - Kopya görünümünün açılacağı gün; aynı gün tekrar verilirse kopya görünümü kapatılır.
 * @returns {void} Döndürülen değer yok.
 */
function bcGunKopyaToggle(gun){
  globalThis._bcKopyaAcikGun = globalThis._bcKopyaAcikGun === gun ? null : gun;
  bcPlanRender();
}

// V2.2.1 — '+№ ekle': girilen №'yu hedef çipi olarak seçime EKLER (mevcut
// çip varsa yalnız işaretlenir). Gün burada OLUŞTURULMAZ — Uygula'da tembel
// doğar (plan state dokunulmaz); doğrulama bcGunNoKontrol aralık dili.
/**
 * Kaynak güne ait çipler konteynerine, belirtilen hedef gün için bir "gün kopya" çipi ekler; çip zaten varsa aktifleştirir.
 * @param {number} kaynakGun - Çiplerin ekleneceği kaynak gün numarası.
 * @returns {void} Bir değer döndürmez.
 */
function bcGunKopyaNoEkle(kaynakGun){
  const input = g('bc-gkopya-no-' + kaynakGun);
  const konteyner = g('bc-gkopya-chips-' + kaynakGun);
  if(!konteyner) return;
  const n = Number.parseInt(input && input.value, 10);
  if(!Number.isInteger(n) || n < 1 || n > 31){ toast('⚠️ Gün 1-31 aralığında bir tam sayı olmalı', true); return; }
  if(n === kaynakGun){ toast('⚠️ Hedef gün kaynakla aynı olamaz', true); return; }
  let chip = konteyner.querySelector('[data-hedef="' + n + '"]');
  if(chip){ chip.classList.add('aktif'); }
  else {
    chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'ek-chip aktif';
    chip.dataset.action = 'bc-gun-kopya-chip';
    chip.dataset.gun = String(kaynakGun);
    chip.dataset.hedef = String(n);
    chip.textContent = 'Gün ' + n;
    konteyner.appendChild(chip);
  }
  if(input) input.value = '';
}

// Kart altı çoklu kopyalama '✅ Uygula': işaretli .ek-chip'ler hedef kümesi
// olur (bcGunKopyalaCoklu). Boş kaynak gün kopyalanamaz (hedefi boşaltma
// veri kaybı — V2.1 politikası). Başarıda plan yeniden çizilir + kopyalama
// alanı KAPANIR; toast '📋 Gün K → Gün a, b (X değişti, Y oluşturuldu)'.
/**
 * Kaynak gündeki seansları, seçili hedef günlere kopyalar; planı yeniden render eder ve kullanıcıya toast bildirimi gösterir.
 * @param {number|string} kaynakGun - Seansların kopyalanacağı kaynak gün.
 * @returns {void} Hiçbir değer döndürmez; kopyalama başarısızsa veya seçim eksikse sadece toast gösterir.
 */
function bcGunKopyalaUygula(kaynakGun){
  const gunler = globalThis._bcGunler || [];
  const src = gunler.find(g => g.gun === kaynakGun);
  if(!src || !(src.seanslar || []).length){ toast('⚠️ Kaynak günde kopyalanacak seans yok', true); return; }
  const hedefler = [...(g('bc-gkopya-chips-' + kaynakGun)?.querySelectorAll('.ek-chip.aktif') || [])]
    .map(el => Number.parseInt(el.dataset.hedef, 10))
    .filter(n => Number.isInteger(n));
  if(!hedefler.length){ toast('⚠️ En az bir hedef gün seçin', true); return; }
  const r = bcGunKopyalaCoklu(gunler, kaynakGun, hedefler);
  if(!r){ toast('⚠️ Gün kopyalanamadı (hedefleri kontrol edin)', true); return; }
  globalThis._bcGunler = r.gunler;
  globalThis._bcKopyaAcikGun = null;
  bcPlanRender();
  toast('📋 Gün ' + kaynakGun + ' → Gün ' + hedefler.slice().sort((a, b) => a - b).join(', ') +
    ' (' + r.degisti.length + ' değişti, ' + r.olusturuldu.length + ' oluşturuldu)');
}

// ═══ V2.1 TAKVİMDEN GÜN EKLEME (bc-gun-takvim — gun-tarih-modal
// dilinin bc uyarlaması: ay takvimi, dokun-işaretle, seçili çipler,
// Onayla). Yalnız bc-tarih ve SONRASI seçilebilir; mevcut gün tarihleri
// mavi vurgulu (dokunuş no-op). ═══
//
// ═══ V2.2 AY-GEÇİŞ/GÜN-SEÇİM DÜZELTMESİ (sahibe hata bildirimi, 2026-09-06:
// "takvimden seçimde sıkıntı — gün tıklanınca ay değişiyor; ay değişince
// gün…"). Kök nedenler: (1) ay durum matematiği (_bcTkAy--/_bcTkYil--)
// inline onclick STRING'lerinde gömülüydü — test edilemez, kırılgan;
// (2) seçimde ÜST SINIR yoktu — başlangıç+31 ötesi tarihler Gün 35/40
// kartları olarak sessizce doğuyordu (bcGunNoKontrol 1..31 aralığını
// zorluyor ama takvim ayağı bunu atlıyordu); (3) başlık/çip tarihleri
// ISO/MM.AY biçimindeydi. Durum artık saf fonksiyonlarda
// (bcTakvimAyKaydir/bcTakvimAyGosterim/bcTakvimSecimEkle), render yalnız
// tüketir; ay durumu TEK skaler offset (0 = başlangıç ayı), seçim Set'i
// ay değişimlerinde DOKUNULMAZ. ═══

let _bcTkOffset = 0; // 0 = başlangıç ayı; ‹/› ±1 — yıl rollover saf katmanda
let _bcTkSecili = new Set();
// R1: el girişi durumu (ui.js _tekTarihGiris* kardeşi).
let _bcTkGirisMetni = '', _bcTkGirisHatasi = '';

// ── V2.2 SAF AY/SEÇİM KATMANI (DOM'suz — vaka-toplu-ac.test.js V2.2 RED-
// ÖNCE kilidi; _bcUtcGun UTC aritmetiği, new Date(string) YOK) ──

// Ay kaydırma: (yil, ayIdx 0..11) + delta tam sayı → normalize {yil, ay}.
// Yıl sınırı her iki yönde doğru taşar (Aralık 2026 +1 → Ocak 2027).
/**
 * Verilen yıl, ay indeksi ve delta değerlerini kullanarak takvim tarihini hesaplar.
 * @param {number} yil - Yıl değeri.
 * @param {number} ayIdx - Ay indeksi (0'dan başlayan).
 * @param {number} delta - Ay kaydırma miktarı.
 * @returns {Object} Hesaplanmış yıl ve ay değerlerini içeren nesne ({yil, ay}).
 */
function bcTakvimAyKaydir(yil, ayIdx, delta){
  const toplam = Math.trunc(Number(yil) || 0) * 12 + Math.trunc(Number(ayIdx) || 0) + Math.trunc(Number(delta) || 0);
  return { yil: Math.floor(toplam / 12), ay: ((toplam % 12) + 12) % 12 };
}

// Ay gösterimi: başlangıç tarihinin ayinden ayOffset ay ilerideki ayın
// hücre matrisi. Döner: { yil, ay(0..11), etiket('Eylül 2026'),
// bosluk(Pazartesi-bazlı baştaki boş hücre sayısı),
// hucreler:[{gunNo, tarihISO, disiMi}] }. Komşu-ay hücresi ÜRETİLMEZ
// (disiMi daima false) — bir gün tıklaması asla başka ayın tarihine
// düşemez. Etiket Türkçe statik adlardan (TZ'den bağımsız). Izgara ORTAK
// ÇEKİRDEKTEN gelir (tarihAyIzgara — js/tarih/tarih.js; F3 birleşmesi:
// new Date/yerel-ayar üretimi kalmadı, hafta matematiği tek kaynakta).
// Başlangıç geçersizse bugün'ün ayine düşer (patlamaz; _bcTkBaslangic
// zaten bugün fallback'li); yıl 1..9999 dışında boş ızgara döner.
/**
 * Geçerli bir başlangıç tarihi stringi veya ay ofseti verilerek Belgesel Takviminde gösterilecek ay bilgilerini hesaplar.
 * @param {string} baslangicDateStr Geçerli bir başlangıç tarihi stringi (YYYY-MM-DD formatında) veya boş.
 * @param {number} ayOffset Ay kaydırma ofseti.
 * @returns {Object} Yıl, ay adı etiketi, baştaki boşluk sayısı ve gün hücrelerinden oluşan nesne.
 */
function bcTakvimAyGosterim(baslangicDateStr, ayOffset){
  const p = String(baslangicDateStr || '').split('-').map(Number);
  const gecerli = p.length === 3 && p.every(x => Number.isFinite(x));
  const bugunP = bugun().split('-').map(Number);
  const y0 = gecerli ? p[0] : bugunP[0];
  const m0 = gecerli ? p[1] : bugunP[1];
  const yer = bcTakvimAyKaydir(y0, m0 - 1, ayOffset);
  const yil = yer.yil, ay = yer.ay;
  const etiket = TARIH_AY_ADLARI[ay] + ' ' + yil;
  const izgaraHucreleri = (tarihAyIzgara(yil, ay + 1) || { hucreler: [] }).hucreler;
  let bosluk = 0; // baştaki null'lar = ayın 1'inin hafta içi konumu
  while(bosluk < izgaraHucreleri.length && izgaraHucreleri[bosluk] === null) bosluk++;
  const hucreler = izgaraHucreleri
    .filter(h => h !== null)
    .map(h => ({ gunNo: h.gun, tarihISO: h.iso, disiMi: false }));
  return { yil, ay, etiket, bosluk, hucreler };
}

// Seçim toggle + sınırlar — SAF: girdi dizisi MUTASYONLANMAZ, yeni dizi
// döner. Sıra: toggle-çıkarma (mevcut seçim hep geçerliyse çıkar) →
// min: başlangıç (dahil) → maks: Gün 31 = başlangıç+30 (RPC v4 p_items
// gun 1..31 alanıyla parite — bcGunNoKontrol aralığının takvim ayağı).
// Red: { ok:false, secimler: dokunulmamış kopya, mesaj } — UI toast'lar.
function bcTakvimSecimEkle(secimler, tarihISO, baslangicDateStr){
  const liste = [...new Set(secimler || [])].sort();
  if(liste.includes(tarihISO)){
    return { ok: true, eklendi: false, secimler: liste.filter(d => d !== tarihISO), mesaj: null };
  }
  const basGun = _bcUtcGun(baslangicDateStr);
  const isoGun = _bcUtcGun(tarihISO);
  if(basGun === null) return { ok: false, eklendi: false, secimler: liste, mesaj: '⚠️ Başlangıç tarihi geçersiz' };
  if(isoGun === null) return { ok: false, eklendi: false, secimler: liste, mesaj: '⚠️ Geçersiz tarih' };
  if(isoGun < basGun) return { ok: false, eklendi: false, secimler: liste, mesaj: '⚠️ Başlangıç tarihinden önceki gün seçilemez' };
  if(isoGun - basGun > 30){
    const sonISO = new Date((basGun + 30) * 86400000).toISOString().slice(0, 10);
    return { ok: false, eklendi: false, secimler: liste, mesaj: '⚠️ Başlangıçtan itibaren en fazla 31 gün seçilebilir (son gün: ' + bcTakvimBaslikTarihi(sonISO) + ')' };
  }
  return { ok: true, eklendi: true, secimler: [...liste, tarihISO].sort(), mesaj: null };
}

// Başlık tarihi 'YYYY-MM-DD' → 'DD.MM.YYYY' (TR); geçersiz → bugün.
/**
 * 'Y-A-G' biçimindeki tarih dizgesini 'GG.AA.YYYY' biçimine dönüştürür; geçersiz girdide bugünün tarihini kullanır.
 * @param {string} tarihStr - 'Yil-Ay-Gun' biçiminde tarih dizgesi; boş veya geçersizse bugünün tarihi kullanılır.
 * @returns {string} 'GG.AA.YYYY' biçiminde, sıfırlarla doldurulmuş tarih dizgesi.
 */
function bcTakvimBaslikTarihi(tarihStr){
  const p = String(tarihStr || '').split('-').map(Number);
  const t = (p.length === 3 && p.every(x => Number.isFinite(x))) ? p : bugun().split('-').map(Number);
  return String(t[2]).padStart(2, '0') + '.' + String(t[1]).padStart(2, '0') + '.' + String(t[0]).padStart(4, '0');
}

// Seçim çipi 'YYYY-MM-DD' → 'DD.AA' (eski MM.AA '09.15' ters-okuması
// kilitlenir); biçim dışı → ''.
/**
 * ISO tarih biçimindeki (YYYY-AA-GG) girdiyi "GG.AA" biçimine çevirir; geçersiz girdi için boş dize döndürür.
 * @param {*} iso - YYYY-AA-GG biçiminde tarih içeren değer.
 * @returns {string} "GG.AA" biçiminde gün.ay ifadesi; girdi geçerli bir ISO tarih değilse boş dize.
 */
function bcTakvimChipEtiketi(iso){
  const s = String(iso || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.slice(8, 10) + '.' + s.slice(5, 7) : '';
}

// ── V2.2 DOM KATMANI (ince — yalnız saf katmanı tüketir) ──

/**
 * Kanonik ISO tarih değerini döndürür; yoksa bugünün tarihini döndürür.
 * @returns {string} bcTarihDeger() sonucu, boşsa bugunun tarihi.
 */
function _bcTkBaslangic(){
  // V2.3-W20: kanonik ISO tek kapıdan (input.value artık DD.MM.YYYY görünüm)
  return bcTarihDeger() || bugun();
}

/**
 * Doğum günü takvimi görünümünü sıfırlayıp açar; ofseti ve seçimleri temizler.
 * @returns {void}
 */
function bcTakvimAc(){
  _bcTkOffset = 0;
  _bcTkSecili = new Set();
  _bcTkGirisMetni = ''; _bcTkGirisHatasi = '';
  bcTakvimRender();
}

// ‹/› — tek saf giriş noktası. Eski inline `_bcTkAy--;if(_bcTkAy<0)…`
// wrap matematiği KALDIRILDI (ay durumu tek skaler offset; yıl rollover
// bcTakvimAyGosterim içinde). Seçim Set'i DOKUNULMAZ — ay değişince
// seçimler kalıcı.
function bcTakvimAyDegistir(delta){
  const onceki = _bcTkOffset;
  _bcTkOffset += Math.trunc(Number(delta) || 0);
  // R1 REVİZYON (denetim B4): ızgara etki alanı 1..9999 — hedef ay sınır
  // dışına çıkıyorsa adım REDDEDİLİR (offset geri alınır; 9999-12 › ile
  // yıl 10000 + boş ızgara üretilmesi kapatıldı).
  const yer = bcTakvimAyGosterim(_bcTkBaslangic(), _bcTkOffset);
  if(!(yer.yil >= 1 && yer.yil <= 9999)){
    _bcTkOffset = onceki;
    return;
  }
  bcTakvimRender();
}

// R1 bulgu 4: başlık dropdown işleyicileri — offset TEK skaler durum olduğu
// için ay/yıl seçimi offset deltasıdır (hedef ay-indeksi − görüntülenen ay;
// yıl ve ay ayrı seçicilerdir, biri ötekinin yılını kaydırmaz).
/**
 * Verilen ay değerini doğrulayarak geçerli bir ay seçimi yapar, offset'i günceller ve takvimi yeniden render eder.
 * @param {number} deger Seçilecek ay numarası (0-11 arası).
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcTakvimAySec(deger){
  const ay = Math.trunc(Number(deger));
  if(!(ay >= 0 && ay <= 11)) return;
  const yer = bcTakvimAyGosterim(_bcTkBaslangic(), _bcTkOffset);
  _bcTkOffset += ay - yer.ay;
  bcTakvimRender();
}
/**
 * Verilen yılı alarak BC takvimindeki offset değerini günceller ve takvimi yeniden render eder.
 * @param {number} deger - Ayarlanacak yıl değeri.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcTakvimYilSec(deger){
  const yil = Math.trunc(Number(deger));
  if(!(yil >= 1 && yil <= 9999)) return;
  const yer = bcTakvimAyGosterim(_bcTkBaslangic(), _bcTkOffset);
  _bcTkOffset += (yil * 12 + yer.ay) - (yer.yil * 12 + yer.ay);
  bcTakvimRender();
}

// R1 bulgu 3: el girişi — tarihGirisCoz (ayraç toleranslı) → SAF
// bcTakvimSecimEkle kapısından seçime ekler/çıkarır (hücre tıkıyla AYNI
// doğrulama: başlangıç öncesi red, 31-gün üst sınırı), görünüm o aya atlar;
// red → satır içi hata (toast değil — kanonik yüzeydekiyle aynı dil).
/**
 * 'bc-takvim-giris' alanındaki tarih girişini çözümleyip geçerliyse takvim seçimine ekler; maske veya ayrıştırma hatasında hatayı kaydedip takvim yeniden çizer.
 * @returns {void} Değer döndürmez.
 */
function bcTakvimGirisUygula(){
  const inp = document.getElementById('bc-takvim-giris');
  const metin = inp ? inp.value : '';
  // R1 REVİZYON B1b: bekleyen maske hatası tarihGirisCoz'dan ÖNCE reddeder
  // (tarihSeciciMaskeHatasiAl — ui.js pencere-global'i, bagla ile aynı desen).
  const maskeHatasi = tarihSeciciMaskeHatasiAl('bc-takvim-giris');
  if(maskeHatasi){
    _bcTkGirisMetni = metin;
    _bcTkGirisHatasi = maskeHatasi;
    bcTakvimRender();
    return;
  }
  const r = tarihGirisCoz(metin);
  if(!r.ok){
    _bcTkGirisMetni = metin;
    _bcTkGirisHatasi = r.error;
    bcTakvimRender();
    return;
  }
  const secim = bcTakvimSecimEkle([..._bcTkSecili], r.iso, _bcTkBaslangic());
  if(!secim.ok){
    _bcTkGirisMetni = metin;
    // SAF kapının mesajı '⚠️ ' ile gelir; render bir tane daha ekler — çift
    // emoji olmasın (review bulgusu).
    _bcTkGirisHatasi = String(secim.mesaj || '').replace(/^⚠️\s*/, '');
    bcTakvimRender();
    return;
  }
  _bcTkSecili = new Set(secim.secimler);
  _bcTkGirisMetni = '';
  _bcTkGirisHatasi = '';
  const yer = bcTakvimAyGosterim(_bcTkBaslangic(), _bcTkOffset);
  _bcTkOffset += (Number(r.iso.slice(0, 4)) * 12 + (Number(r.iso.slice(5, 7)) - 1)) - (yer.yil * 12 + yer.ay);
  bcTakvimRender();
}

/**
 * Tedavi günlerini takvimden seçmek için modal pencereyi oluşturur veya günceller.
 * Takvim kapsayıcısı yoksa oluşturulur; başlangıç tarihinden itibaren 31 günlük
 * aralıkta ay görünümü hesaplanır. Mevcut (planlı) günler mavi vurgulanır ve
 * tıklanamaz; geçmiş tarihler seçilemez; seçili tarihler yeşil işaretlenir ve
 * etiket (chip) olarak listelenir. Ay/yıl dropdown'ları, elle gg.aa.yyyy girişi
 * (maske ve Enter desteğiyle), giriş hata mesajı ile "Ekle" ve "İptal" düğmelerini
 * içeren kart HTML'i kapsayıcıya yazılır; arka plana tıklayınca kapanır.
 * @returns {void} Değer döndürmez; sonucu DOM'a yazar.
 */
function bcTakvimRender(){
  tarihSeciciStilEnjekte();
  let box = document.getElementById('bc-gun-takvim');
  if(!box){
    box = document.createElement('div');
    box.id = 'bc-gun-takvim';
    box.className = 'tarih-modal-tasiyici';
    box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:300;display:flex';
    box.onclick = e => { if (e.target === box) box.remove(); };
    document.body.appendChild(box);
  }
  const baslangic = _bcTkBaslangic();
  const gosterim = bcTakvimAyGosterim(baslangic, _bcTkOffset);
  const basGun = _bcUtcGun(baslangic);
  // mevcut günlerin tarihleri mavi vurgulanır (Gün № = tarih + N−1)
  const tarihdenGun = {};
  (globalThis._bcGunler || []).forEach(gn => {
    const iso = dFwd(baslangic, (Number(gn.gun) || 1) - 1);
    if(iso) tarihdenGun[iso] = gn.gun;
  });

  let kareler = '';
  for(let i = 0; i < gosterim.bosluk; i++) kareler += '<div></div>';
  for(const h of gosterim.hucreler){
    const iso = h.tarihISO;
    const isoGun = _bcUtcGun(iso);
    const onceMi = basGun !== null && isoGun !== null && isoGun < basGun;
    const mevcutNo = tarihdenGun[iso] || null;
    const secili = _bcTkSecili.has(iso);
    let stil = 'color:var(--ink);';
    if(mevcutNo) stil = 'background:rgba(42,107,181,.15);color:var(--blue);border:1.5px solid var(--blue);';
    else if(secili) stil = 'background:var(--green);color:#fff;';
    const tik = (onceMi || mevcutNo) ? '' : ' onclick="bcTakvimToggle(&#39;' + iso + '&#39;)"';
    kareler += '<div' + tik + (mevcutNo ? ' title="Gün ' + mevcutNo + ' planlı"' : '') +
      ' style="aspect-ratio:1;display:flex;align-items:center;justify-content:center;border-radius:8px;font-size:.9rem;font-weight:700;cursor:' + (onceMi ? 'not-allowed;opacity:.35;' : 'pointer;') + stil + '">' + h.gunNo + '</div>';
  }

  const seciliList = [..._bcTkSecili].sort();
  const seciliHtml = seciliList.length
    ? '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:10px">' +
      seciliList.map(d => '<span style="background:rgba(78,154,42,.12);border:1px solid var(--green);border-radius:6px;padding:2px 8px;font-size:.72rem;font-weight:700;color:var(--green)">' + bcTakvimChipEtiketi(d) + '</span>').join('') +
      '</div>'
    : '<div style="font-size:.75rem;color:var(--ink3);margin-bottom:10px">Tarih seçin</div>';

  // R1 bulgu 4: başlık dropdown'ları. Yıl aralığı başlangıç+31-gün
  // etki alanından (başlangıç .. başlangıç+30 — daha gerisi seçilemez,
  // sonrası boş görünüm); sayfalama başka yıla taşıdıysa o yıl listeye eklenir.
  const yilAralik = tarihYilAraligi(baslangic, dFwd(baslangic, 30), Number(bugun().slice(0, 4)));
  const yilAdaylari = [];
  for(let y = yilAralik[0]; y <= yilAralik[1]; y++) yilAdaylari.push(y);
  if(!yilAdaylari.includes(gosterim.yil)) yilAdaylari.push(gosterim.yil);
  yilAdaylari.sort((a, b) => a - b);
  const aySecenekleri = TARIH_AY_ADLARI.map((ad, i) =>
    '<option value="' + i + '"' + (i === gosterim.ay ? ' selected' : '') + '>' + ad + '</option>').join('');
  const yilSecenekleri = yilAdaylari.map(y =>
    '<option value="' + y + '"' + (y === gosterim.yil ? ' selected' : '') + '>' + y + '</option>').join('');

  box.innerHTML =
    '<div class="tarih-modal-kart">' +
    '<div style="font-size:.78rem;font-weight:800;color:var(--ink3);text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px">📅 Tedavi Günleri — Takvimden Seç (başlangıç: ' + bcTakvimBaslikTarihi(baslangic) + ')</div>' +
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px">' +
    '<button onclick="bcTakvimAyDegistir(-1)" aria-label="Önceki ay" style="' + _takvimNavStil + '">‹</button>' +
    '<select id="bc-takvim-ay-sec" onchange="bcTakvimAySec(this.value)" aria-label="Ay" style="' + _takvimSeciciStil + '">' + aySecenekleri + '</select>' +
    '<select id="bc-takvim-yil-sec" onchange="bcTakvimYilSec(this.value)" aria-label="Yıl" style="' + _takvimSeciciStil + ';flex:0 1 auto">' + yilSecenekleri + '</select>' +
    '<button onclick="bcTakvimAyDegistir(1)" aria-label="Sonraki ay" style="' + _takvimNavStil + '">›</button>' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px;margin-bottom:4px">' +
    TARIH_GUN_ADLARI.map(g => '<div style="text-align:center;font-size:.7rem;font-weight:700;color:var(--ink3);padding:3px">' + g + '</div>').join('') +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px;margin-bottom:12px">' + kareler + '</div>' +
    '<div style="font-size:.78rem;font-weight:800;color:var(--ink3);text-transform:uppercase;margin-bottom:6px">Seçili Günler (' + seciliList.length + ')</div>' +
    seciliHtml +
    '<div style="display:flex;gap:6px;margin-bottom:4px">' +
    '<input id="bc-takvim-giris" type="text" inputmode="numeric" autocomplete="off" placeholder="gg.aa.yyyy" value="' + escAttr(_bcTkGirisMetni) + '" style="flex:1;min-width:0;min-height:40px;background:var(--card2);border:1px solid var(--card3);border-radius:8px;padding:8px;font-size:1rem;color:var(--ink)">' +
    '<button onclick="bcTakvimGirisUygula()" style="min-height:40px;padding:8px 14px;background:var(--card2);border:1px solid var(--card3);border-radius:8px;font-size:.95rem;font-weight:700;cursor:pointer;color:var(--ink)">Uygula</button>' +
    '</div>' +
    '<div id="bc-takvim-giris-hata" role="alert" style="display:' + (_bcTkGirisHatasi ? 'block' : 'none') + ';font-size:.9rem;font-weight:700;color:#c0392b;margin:0 0 8px">' + (_bcTkGirisHatasi ? '⚠️ ' + esc(_bcTkGirisHatasi) : '') + '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
    '<button onclick="bcTakvimOnayla()" style="padding:12px;background:var(--green);color:#fff;border:none;border-radius:10px;font-weight:700;cursor:pointer">Ekle</button>' +
    '<button onclick="bcTakvimKapat()" style="padding:12px;background:#f0f0f0;border:none;border-radius:10px;font-weight:700;cursor:pointer">İptal</button>' +
    '</div></div>';
  // R1: maske + Enter=Uygula (ui.js'teki ortak pencere-global'i).
  tarihSeciciMaskeBagla('bc-takvim-giris', bcTakvimGirisUygula, 'bc-takvim-giris-hata');
  box.style.display = 'flex';
}

// Gün hücresi: doğrulama SAF bcTakvimSecimEkle'de (min başlangıç, maks
// Gün 31); red → zarif toast, Set değişmez.
function bcTakvimToggle(iso){
  const r = bcTakvimSecimEkle([..._bcTkSecili], iso, _bcTkBaslangic());
  if(!r.ok){ toast(r.mesaj, true); return; }
  _bcTkSecili = new Set(r.secimler);
  _bcTkGirisMetni = ''; _bcTkGirisHatasi = '';
  bcTakvimRender();
}

// Onayla: yeni tarihler boş gün olarak eklenir (bir günün seansı olmak
// zorunda — ilk yeni günün '＋ seans ekle' formu AÇIK gelir); mevcut
// günler birleştirilir (dokunulmaz). Üst sınır 31.
/**
 * Takvimden seçilen günleri seans listesine ekler; yeni gün yoksa uyarı verir, en fazla 31 gün tutar, günleri sıralayıp seans formunu açar.
 * @returns {void} Bir değer döndürmez.
 */
function bcTakvimOnayla(){
  const gunNolar = bcTakvimdenGunler([..._bcTkSecili], _bcTkBaslangic());
  const gunler = globalThis._bcGunler || (globalThis._bcGunler = []);
  const mevcut = new Set(gunler.map(g => g.gun));
  const yeniler = gunNolar.filter(n => !mevcut.has(n));
  if(!yeniler.length){ bcTakvimKapat(); toast('⚠️ Yeni eklenecek tarih seçilmedi (mevcut günler mavi)', true); return; }
  let ilk = null, eklendi = 0;
  for(const n of yeniler){
    if(gunler.length >= 31){ toast('⚠️ En fazla 31 gün', true); break; }
    gunler.push({ gun: n, seanslar: [] });
    if(ilk === null) ilk = n;
    eklendi++;
  }
  gunler.sort((a, b) => a.gun - b.gun);
  bcTakvimKapat();
  toast('📅 ' + eklendi + ' gün eklendi — seans ekleyin');
  bcSeansFormAc(ilk); // boş gün tek başına kalamaz: seans formu açık gelir
}

/**
 * ID'si 'bc-gun-takvim' olan elemanı DOM'dan kaldırır.
 * @returns {void} Hiçbir değer döndürmez.
 */
function bcTakvimKapat(){
  const box = document.getElementById('bc-gun-takvim');
  if(box) box.remove();
}

// ═══ V2.3-W20 → F3 (G-20260913) — TEDAVİ TARİHİ TEK-SEÇİM: KANONİK ═══
// Eski W20 takvim bileşeni (kendi ızgara render'ı, bcTakvimAyGosterim
// tüketicisi) KALDIRILDI — yüzey artık KANONİK bileşeni açar
// (tekTarihTakvimAc, ui.js): görsel dil, başlıktan yıl ‹/› ve gg.aa.yyyy
// el girişi (saf tarihParse) bileşenden ücretsiz gelir. W20 kuralları opts
// ile taşınır: min=bugun, maks=bugun+365 (bcTarihSecimEkle matematiğiyle
// aynı: dFwd, uçlar dahil); temizlenebilir YOK (eski bileşende Temizle
// yoktu); Onayla kanonik yazım TEK kapıdan (bcTarihYaz — görüntü TR + ISO
// birlikte) + ipucu + gün kartı başlıkları tazeleme. Davranış delta'ları
// (F3): açılış ayı artık değerin ayıdır (eski hep bugünün ayını açıyordu);
// aralık dışı hücre zaten kapalı çizilir, tıklama toast'suz yoksayılır
// (eski bileşen 'Geçmiş tarih seçilemez' toastı atıyordu).
/**
 * Tek tarih takvimini tedavi tarihi seçimi için açar; bugünden itibaren bir yıla kadar tarih seçimine izin verir ve seçilen tarihi yazar, ipucunu güncelleyip planı yeniden çizer.
 * @returns {void}
 */
function bcTarihSeciciAc(){
  tekTarihTakvimAc({
    baslik: '📅 Tedavi Tarihi — Takvimden Seç',
    deger: bcTarihDeger() || bugun(),
    min: bugun(),
    max: dFwd(bugun(), 365),
    /**
     * ISO formatındaki tarih stringini işleyerek ilgili tarih yazısını günceller, ipucunu yeniler ve planı yeniden render eder.
     * @param {string} iso ISO formatındaki tarih stringi.
     * @returns {void} Fonksiyon bir değer döndürmez.
     */
    onSec: iso => {
      if(!iso) return; // temizlenebilir değil — null seçim yolu yok (savunma)
      bcTarihYaz(iso);
      bcTarihIpucuGuncelle();
      bcPlanRender();
    }
  });
}

// ═══ V2.1 SEANS FORMU ('＋ Bu güne seans ekle') ═══

/**
 * Belirtilen gün parametresini global değişkenlere atar, ilaç önbelleğini (cache) yoksa yükler ve plan render işlemini başlatır.
 * @param {string} gun İşlem yapılacak gün parametresi.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
async function bcSeansFormAc(gun){
  if(!(_drugsCache && _drugsCache.length)){ try { await loadDrugsCache(); } catch(_) {} }
  globalThis._bcSeansFormGun = gun;
  globalThis._bcAktifGunCard = gun;
  bcPlanRender();
}
/**
 * _bcSeansFormGun değişkenini sıfırlayıp plan görünümünü yeniden çizer.
 * @returns {void} Döndürmez.
 */
function bcSeansVazgec(){
  globalThis._bcSeansFormGun = null;
  bcPlanRender();
}

// İlaç checkbox'ı → doz satırı (#bc-srow-<id>: doz/birim/yol ön-dolular,
// doz BOŞ). Değerler [Seansı Ekle] onayında okunur — anlık state sync yok
// (bc-irow deseninin seans formu uyarlaması).
/**
 * Seçili olan satır kontrolünü (checkbox) kontrol eder; işaretliyse yeni satır ekler ve alanı gösterir,
 * işaretlenmezse ilgili satırı kaldırır ve boş kalırsa alanı gizler.
 * @param {Object} chk Checkbox elemanı ve dataset bilgileri içeren nesne.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcSeansChkChange(chk){
  const satirlar = g('bc-sdoz-satirlar');
  if(!satirlar) return;
  const alan = g('bc-sdoz-alani');
  if(chk.checked){
    if(alan) alan.style.display = 'block';
    satirlar.appendChild(_bcSeansDozSatiri(chk.dataset));
  } else {
    const row = g('bc-srow-' + chk.dataset.id);
    if(row) row.remove();
    if(alan && !satirlar.children.length) alan.style.display = 'none';
  }
}

/**
 * Verilen doz satırı verisinden (ds) DOM elemanı oluşturur; hayvan ID'lerini, doz, birim ve uygulama yolu seçeneğini içeren bir satır HTML'i döndürür.
 * @param {Object} ds Doz satırı verisi (id, name, route, unit vb. özelliklere sahip).
 * @returns {HTMLElement} Oluşturulan doz satırı div elemanı.
 */
function _bcSeansDozSatiri(ds){
  const id = ds.id;
  const name = String(ds.name || id).replace(/"/g, '&quot;');
  const route = ds.route || 'IM';
  // 💡 öneri referansı: satırın üretim anındaki seçili hayvanlar (chip listesi);
  // handler en ağır canlı ağırlığı alır (tek doz/kalem sözleşmesi, spec §3.3).
  const hayvanIds = (globalThis._bcHayvanlar || []).map(h => h.id).join(',');
  const row = document.createElement('div');
  row.id = 'bc-srow-' + id;
  row.style.cssText = 'background:rgba(78,154,42,.06);border:1px solid rgba(78,154,42,.2);border-radius:8px;padding:8px;margin-bottom:6px';
  row.innerHTML =
    '<div style="font-size:.78rem;font-weight:700;color:var(--green);margin-bottom:5px">' + name + '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">' +
    '<div style="display:flex;gap:4px">' +
    '<input type="number" id="bc-sdoz-' + id + '" min="0.01" step="0.01" placeholder="Doz" class="fi" style="margin:0;flex:1;min-width:0">' +
    _dozHintBtnHtml('bc-sdoz-' + id, id, hayvanIds) +
    '</div>' +
    '<input type="text" id="bc-sunit-' + id + '" placeholder="Birim" value="' + escAttr(ds.unit || 'ml') + '" class="fi" style="margin:0">' +
    '</div>' +
    '<select id="bc-srot-' + id + '" class="fsel" style="margin-top:5px">' +
    '<option value="">Uygulama yolu</option>' +
    '<option ' + (route === 'IM' ? 'selected' : '') + ' value="IM">IM — Kas ici</option>' +
    '<option ' + (route === 'IV' ? 'selected' : '') + ' value="IV">IV — Damar ici</option>' +
    '<option ' + (route === 'SC' ? 'selected' : '') + ' value="SC">SC — Deri alti</option>' +
    '<option ' + (route === 'PO' ? 'selected' : '') + ' value="PO">PO — Agizdan</option>' +
    '<option value="Topikal">Topikal</option>' +
    '<option value="Intrauterin">Intrauterin</option>' +
    '<option ' + (route === 'Meme içi' ? 'selected' : '') + ' value="Meme içi">Meme içi</option>' +
    '</select>';
  return row;
}

// [Seansı Ekle]: saat + işaretli ilaçların doz/birim'ini doğrular
// (sablonSeansEkle aynası), kalem state'e YAZAR, seansı saate göre ASC
// ekler, seans listesini cerrahi çizer; form AÇIK kalır, yalnız saat
// sıfırlanır (seans A → 20:00 → seans B akışı). Kalem state'e girmeden
// şablon Şablonsuz'a döner (karşılıklı dışlama).
/**
 * Belirtilen gün için seans ekleme işlemini gerçekleştirir.
 * Kullanıcı tarafından seçilen saat ve ilaçları (doz, birim, yol) doğrular,
 * seçilen ilaçları günün seans listesine ekler ve seans çizimini günceller.
 * @param {string} gun Eklenecek seansın yapılacağı gün adı.
 * @returns {void} İşlem başarılı veya hata durumunda bir değer döndürmez.
 */
function bcSeansEkle(gun){
  const gunObj = (globalThis._bcGunler || []).find(g => g.gun === gun);
  if(!gunObj) return;
  const saat = (g('bc-gsaat')?.value || '').trim();
  if(!saat){ toast('⚠️ Seans saati girin', true); return; }
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(saat)){ toast('⚠️ Geçerli saat girin (SS:DD)', true); return; }
  const secililer = [];
  let hata = false;
  document.querySelectorAll('.bc-schk:checked').forEach(chk => {
    if(hata) return;
    const id = chk.dataset.id;
    const dose = Number.parseFloat(g('bc-sdoz-' + id)?.value);
    const unit = (g('bc-sunit-' + id)?.value || '').trim();
    const route = g('bc-srot-' + id)?.value || null;
    if(!dose || dose <= 0){ toast(chk.dataset.name + ': geçerli doz girin', true); hata = true; return; }
    if(!unit){ toast(chk.dataset.name + ': birim girin', true); hata = true; return; }
    const d = (_drugsCache || []).find(x => x.id === id);
    secililer.push({
      id,
      name: d?.name || chk.dataset.name || id,
      dose, unit, route,
      legacy: d ? !!d._legacy : chk.dataset.legacy === 'true',
      stock_id: d ? (d.stock_id || null) : null,
    });
  });
  if(hata) return;
  if(!secililer.length){ toast('⚠️ En az bir ilaç seçin', true); return; }
  bcSablonaDonustur();
  const ilaclar = {};
  secililer.forEach(k => {
    ilaclar[k.id] = { name: k.name, dose: k.dose, unit: k.unit, route: k.route, legacy: k.legacy, stock_id: k.stock_id };
  });
  gunObj.seanslar = gunObj.seanslar || [];
  gunObj.seanslar.push({ saat, ilaclar });
  gunObj.seanslar.sort((a, b) => (a.saat || '').localeCompare(b.saat || ''));
  _bcSeanslariCiz(gun);
  saatYaz('bc-gsaat', '09:00');
  bcButonEtiketi();
}

/**
 * Belirtilen günün seans dizisinden verilen indeksdeki seansı siler.
 * @param {string} gun Silinmesi istenen günün adı.
 * @param {number} si Silinmesi istenen seansın dizideki indeks numarası.
 * @returns {void} İşlem başarılıysa undefined döndürür, hata durumunda işlemi iptal eder.
 */
function bcSeansSil(gun, si){
  const gunObj = (globalThis._bcGunler || []).find(g => g.gun === gun);
  if(!gunObj || !gunObj.seanslar || gunObj.seanslar[si] === undefined) return;
  gunObj.seanslar.splice(si, 1);
  bcPlanRender();
}

/**
 * Belirtilen gün ve seans numarasındaki ilaç listesinden verilen drugId'yi siler.
 * İlaç listesi boş kalırsa, o seansı günden kaldırır.
 * @param {string} gun Silinmek istenen günün adı.
 * @param {number} si Silinmek istenen seansın dizideki indeksi.
 * @param {string} drugId Silinmek istenen ilacın ID'si.
 * @returns {void} İşlem tamamlandıktan sonra bir değer döndürmez.
 */
function bcKalemSil(gun, si, drugId){
  const gunObj = (globalThis._bcGunler || []).find(g => g.gun === gun);
  const seans = gunObj && gunObj.seanslar ? gunObj.seanslar[si] : null;
  if(!seans || !seans.ilaclar) return;
  delete seans.ilaclar[drugId];
  if(!Object.keys(seans.ilaclar).length){
    // son kalemi çıkarılan seans boş kalır — seanssız gün hatasına düşmesin
    gunObj.seanslar.splice(si, 1);
  }
  bcPlanRender();
}

// Karşılıklı dışlama (ilaç→şablon): radyoyu "Şablonsuz"a çeker, state'i
// temizler. Zaten Şablonsuz ise (state null + default işaretli/rendesiz)
// no-op — false döner; değişiklik olduysa true.
function bcSablonaDonustur(){
  const dflt = document.querySelector('input[name="bc-sablon"][value=""]');
  if(globalThis._bcSeciliSablonId == null && (!dflt || dflt.checked)) return false;
  globalThis._bcSeciliSablonId = null;
  document.querySelectorAll('input[name="bc-sablon"]').forEach(r => { r.checked = (r.value === ''); });
  return true;
}

// Karşılıklı dışlama (şablon→kalem): gerçek bir şablon seçildiyse TÜM
// günlerin seansları temizlenir + açık seans formu kapanır (V2.1'de kalem
// state'i seansların içindedir — eski 'secili state' düzlemi kalktı).
/**
 * Seçili tüm şablon ilaç onay kutularını temizler, günlerin seanslarını boşaltır,
 * aktif gün bilgisini sıfırlar ve planı ile buton etiketini yeniden çizer.
 * @returns {void}
 */
function bcSablonIlacTemizle(){
  document.querySelectorAll('.bc-schk:checked').forEach(chk => { chk.checked = false; });
  (globalThis._bcGunler || []).forEach(gn => { gn.seanslar = []; });
  globalThis._bcSeansFormGun = null;
  bcPlanRender();
  bcButonEtiketi();
}

// Dinamik buton etiketi (V2.1): HERHANGİ bir günün herhangi bir seansında
// ilaç varsa "💊 Tedaviyi Uygula", yoksa "🩺 Vakaları Aç". Yalnız seans
// state'i sorgulanır — kalem [Seansı Ekle] onayıyla state'e yazıldığından
// DOM sorgusuna gerek kalmadı (V2'deki aktif-gün DOM kontrolü kalktı).
/**
 * Global `_bcGunler` dizisinden seanslar ve ilaçlar içeren kayıtları kontrol ederek,
 * en az bir ilacı olan bir kayıt bulunduğunda '💊 Tedaviyi Uygula', yoksa '🩺 Vakaları Aç' döndürür.
 * @returns {string} Duruma göre döndürülen Türkçe mesaj.
 */
function bcButonMetni(){
  const varMi = (globalThis._bcGunler || []).some(gn => (gn.seanslar || []).some(s => Object.keys(s.ilaclar || {}).length > 0));
  return varMi ? '💊 Tedaviyi Uygula' : '🩺 Vakaları Aç';
}
/**
 * 'bc-submit' ID'li buton elemanını bulup, mevcut buton metni fonksiyonundan gelen değeri butonun metni olarak ayarlar.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bcButonEtiketi(){
  const btn = g('bc-submit');
  if(btn) btn.textContent = bcButonMetni();
}

// Gün planını RPC v4 p_items sözleşmesine toplar (V2.1: seans-saat
// eşlemeli) — {hatalar:[strings], items:[{gun, kalemler:[...]}]}.
//   - STATE-TABANLI: kalem [Seansı Ekle] anında state'te — DOM harvest yok.
//   - TÜM günler boşsa {hatalar:[], items:[]} — eski akış (vaka ilaçsız veya
//     şablon yolu) korunur.
//   - Herhangi bir günde kalem varsa: seanssız gün hata alır ('Gün N: en az
//     bir seans ekleyin ya da günü silin'); seans saati SS:DD regex'ten
//     geçer; satır hataları gün+saat önekli: 'Gün N (<saat>): <ad>: doz
//     girin' / '... birim girin'; hatalı satırın öğesi TOPLANMAZ.
//   - kalem.saat HER ZAMAN seans saatini taşır; gün-düzlemi 'saat' alanı
//     GÖNDERİLMEZ (replace-old-day-saat semantiği — aynı ilacın A/B
//     seansları sunucuda ayrı planned_time'lı uygulamalara düşer).
//   - drug_product_id/stok_id: kalem state'inde check anında çözülür;
//     eksikse _drugsCache fallback (legacy stok kaleminde drug_product_id null).
/**
 * Global `_bcGunler` dizisinden geçerli günleri, seansları ve ilaç kalemlerini kontrol ederek
 * hataları toplar ve geçerli kalemleri döndürür.
 * @returns {Object} `hatalar` (hata mesajları dizisi) ve `items` (geçerli gün ve kalemler objesi dizisi) içeren bir nesne.
 */
function bcGunlardenItems(){
  const gunler = globalThis._bcGunler || [];
  const herhangiKalem = gunler.some(gn => (gn.seanslar || []).some(s => Object.keys(s.ilaclar || {}).length > 0));
  if(!herhangiKalem) return { hatalar: [], items: [] };
  const hatalar = [];
  const items = [];
  gunler.slice().sort((a, b) => a.gun - b.gun).forEach(gn => {
    const gunNo = gn.gun;
    const seanslar = gn.seanslar || [];
    if(!seanslar.length){ hatalar.push('Gün ' + gunNo + ': en az bir seans ekleyin ya da günü silin'); return; }
    const kalemler = [];
    seanslar.forEach(seans => {
      const saat = (seans.saat || '').trim();
      if(!saat){ hatalar.push('Gün ' + gunNo + ': seans saati girin'); return; }
      if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(saat)){ hatalar.push('Gün ' + gunNo + ': geçersiz seans saati (' + saat + ')'); return; }
      const ids = Object.keys(seans.ilaclar || {});
      if(!ids.length) return; // boş seans — sessiz atlanır (yarıda kalan draft)
      ids.forEach(id => {
        const k = seans.ilaclar[id] || {};
        const d = (_drugsCache||[]).find(x => x.id === id);
        const legacy = k.legacy !== undefined ? !!k.legacy : !!(d && d._legacy);
        const stockId = k.stock_id !== undefined ? (k.stock_id || null) : (d?.stock_id || null);
        const dose = Number.parseFloat(k.dose);
        const unit = (k.unit || '').trim();
        let satirHatali = false;
        if(!Number.isFinite(dose) || dose <= 0){ hatalar.push('Gün ' + gunNo + ' (' + saat + '): ' + (k.name || id) + ': doz girin'); satirHatali = true; }
        if(!unit){ hatalar.push('Gün ' + gunNo + ' (' + saat + '): ' + (k.name || id) + ': birim girin'); satirHatali = true; }
        if(satirHatali) return;
        kalemler.push({
          drug_product_id: legacy ? null : id,
          stok_id: stockId,
          dose: dose,
          unit: unit,
          route: (k.route || '').trim() || null,
          saat: saat,
        });
      });
    });
    if(!kalemler.length) return; // tüm seansları hatalı gün — hatalar zaten toplandı
    items.push({ gun: gunNo, kalemler });
  });
  return { hatalar, items };
}

// V2.2.2 (W16) — gün planı state'ini tedavi_sablon_kaydet p_kalemler.kalemler
// sözleşmesine düzleştirir (sablonKaydet ui.js:4527 kalem biçiminin aynası):
// [{gun_no, planned_time, stok_id, drug_product_id, dose, unit, route}].
// gun_no AS-IS (boşluklu plan korunur — W15 RPC sözleşmesi), planned_time =
// seans saati, dose Number, route boş→null; legacy/stok_id çözümü
// bcGunlardenItems aynası. Doğrulama YAPMAZ — çağıran (bcSablonKaydet)
// bcGunlardenItems hatalarını önce raporlar. Saf (girdi mutasyonlanmaz).
/**
 * Verilen günler dizisindeki seansları ve ilaçları işleyerek,
 * stok bilgilerini ve miras (legacy) durumlarını kontrol ederek
 * kalemler dizisi oluşturur.
 * @param {Array} gunler İşlenecek günlerin (gun objeleri) bulunduğu dizi.
 * @returns {Array} Oluşturulan kalemlerden oluşan dizi.
 */
function bcSablonKalemleriOlustur(gunler){
  const kalemler = [];
  (gunler || []).slice().sort((a, b) => a.gun - b.gun).forEach(gn => {
    (gn.seanslar || []).forEach(seans => {
      Object.keys(seans.ilaclar || {}).forEach(id => {
        const k = seans.ilaclar[id] || {};
        const d = (_drugsCache||[]).find(x => x.id === id);
        const legacy = k.legacy !== undefined ? !!k.legacy : !!(d && d._legacy);
        const stockId = k.stock_id !== undefined ? (k.stock_id || null) : (d?.stock_id || null);
        kalemler.push({
          gun_no: gn.gun,
          planned_time: (seans.saat || '').trim(),
          stok_id: stockId,
          drug_product_id: legacy ? null : id,
          dose: Number.parseFloat(k.dose),
          unit: (k.unit || '').trim(),
          route: (k.route || '').trim() || null,
        });
      });
    });
  });
  return kalemler;
}

// V2.2.2 (W16) — şablon kaydet mini-formunun canlı özeti (saf):
// 'İçerik: N gün · M seans (gün 1,2,5)' — _renderSablonSecim şablon satırı
// 'N gün · M seans' dilinin aynısı (N = kalem taşıyan gün sayısı,
// M = kalem sayısı). Taslak/geçersiz kalemler (doz/birim boş) SAYILMAZ;
// geçerli kalem yoksa 'İçerik: boş plan'.
/**
 * Verilen gün listesi için geçerli kalemleri filtreleyip, toplam gün ve seans sayısıyla birlikte özet metni döndürür.
 * @param {Array} gunler Filtreleme işlemi için kullanılacak gün listesi.
 * @returns {String} Gün ve seans sayısını içeren özet metin veya 'İçerik: boş plan' mesajı.
 */
function bcSablonOzetMetni(gunler){
  const gecerli = bcSablonKalemleriOlustur(gunler).filter(k => Number.isFinite(k.dose) && k.unit);
  if(!gecerli.length) return 'İçerik: boş plan';
  const gunNos = [...new Set(gecerli.map(k => k.gun_no))].sort((a, b) => a - b);
  return 'İçerik: ' + gunNos.length + ' gün · ' + gecerli.length + ' seans (gün ' + gunNos.join(',') + ')';
}

// ═══ V2.3 (W18, 2026-09-07) — ŞABLONA TOHUMLAMA + 📂 ŞABLON YÜKLE ═══

// bc-tohum üçlüsünü tedavi_sablon_kaydet p_kalemler.tohumlama_plani
// sözleşmesine (W15 GT + 20260730000001: {gun_ofset integer ≥0,
// planned_time 'HH:MM'}) haritalar. İstek YOKSA null döner — çağıran
// (bcSablonKaydet) anahtarı GÖNDERMEZ (sablonKaydet ui.js konvansiyonu:
// jsonb 'null' gönderimi doğrulamayı bozar; anahtarın yokluğu = tohumlama
// yok). gun 0..365 kelepir (submitBulkCase paritesi + RPC guard), geçersiz/
// boş saat '08:00' varsayılanına düşer. Saf, DOM'suz.
/**
 * Verilen istek için şablon tohum payload'ı oluşturur; istek yoksa null döndürür.
 * Gün ofseti 0-365 aralığına kırpılır, saat "HH:MM" biçiminde değilse '08:00' varsayılanı kullanılır.
 * @param {*} istenen - Tohum payload'ının oluşturulup oluşturulmayacağını belirleyen istek değeri; falsy ise null döner.
 * @param {string} gunStr - Gün ofseti olarak ayrıştırılacak gün değeri metni.
 * @param {string} saatStr - Planlanan saat metni; "HH:MM" biçiminde olmalıdır.
 * @returns {Object|null} {gun_ofset, planned_time} alanlarını içeren nesne ya da istek yoksa null.
 */
function bcSablonTohumPayload(istenen, gunStr, saatStr){
  if(!istenen) return null;
  const n = Number.parseInt(gunStr, 10);
  const gun_ofset = Number.isInteger(n) ? Math.max(0, Math.min(365, n)) : 0;
  const s = String(saatStr || '').trim();
  const planned_time = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s) ? s : '08:00';
  return { gun_ofset, planned_time };
}

// Şablon geri çağırma saf özü: IDB tedavi_sablonu satırı (+ sablon_id'ye
// göre filtrelenmiş tedavi_sablonu_kalem satırları) → bc plan editörü
// state'i {gunler, tohumlama}.
//   gunler: [{gun: <gun_no ASC>, seanslar: [{saat, ilaclar: {<drugId>:
//   {name, dose, unit, route, legacy, stock_id}}}]}] — kalemler
//   (gun_no, planned_time) düzleminde seanslara gruplanır (criterion 14:
//   boşluklu gun_no AS-IS korunur), seans saatleri ASC, planned_time
//   'HH:MM' dilimlenir (Postgres time '::00' soneki).
//   ilaç anahtarı drug_product_id; legacy (drug_product_id null) kalemde
//   stok_id — builder _sablonDrugName anahtar dili. name drugs cache'ten
//   (ikinci argüman, opsiyonel) çözülür; yoksa kalem>_drugsCache fallback.
//   tohumlama: {gun_ofset, planned_time} | null — 20260730000001 normalize
//   dili: geçersiz/eksik alan → null.
// Saf (girdi mutasyonlanmaz) — uygulayıcı bcSablonYukleUygula.
/**
 * Sablon objesinden planlanmış ilaçları gün ve saat bazında gruplayarak döndürür.
 * @param {Object} sablon İlaç planı bilgilerini içeren sablon nesnesi.
 * @param {Array} drugs İlaç önbelleği dizi; tanımlı değilse global _drugsCache kullanılır.
 * @returns {Object} Gün ve saat anahtarlarıyla ilaç detaylarını içeren obje.
 */
function bcSablondenPlan(sablon, drugs){
  // _drugsCache ui.js'te bildirilen script-ler-arası lexical global'dir —
  // typeof guard'ı (vm test sandbox'ında bağlantı yok; UI çağıranı açık
  // argüman gönderir, bu dal yalnız güvenlik ağı).
  const cache = drugs !== undefined ? drugs
    : (typeof _drugsCache !== 'undefined' ? _drugsCache : []) || [];
  const seansMap = new Map(); // gun_no → Map(saat → ilaclar)
  (sablon?.kalemler || []).forEach(k => {
    const gunNo = Number(k.gun_no);
    if(!Number.isInteger(gunNo) || gunNo < 1) return;
    const saat = String(k.planned_time || '').slice(0, 5);
    const drugId = k.drug_product_id || k.stok_id;
    if(!drugId) return;
    if(!seansMap.has(gunNo)) seansMap.set(gunNo, new Map());
    const saatMap = seansMap.get(gunNo);
    if(!saatMap.has(saat)) saatMap.set(saat, {});
    const d = (cache || []).find(x => x.id === drugId);
    saatMap.get(saat)[drugId] = {
      name: d?.name || 'İlaç',
      dose: Number(k.dose),
      unit: k.unit || '',
      route: k.route || null,
      legacy: !k.drug_product_id,
      stock_id: k.stok_id || null,
    };
  });
  const gunler = [...seansMap.keys()].sort((a, b) => a - b).map(gunNo => ({
    gun: gunNo,
    seanslar: [...seansMap.get(gunNo).keys()].sort((a, b) => a.localeCompare(b))
      .map(saat => ({ saat, ilaclar: seansMap.get(gunNo).get(saat) })),
  }));
  let tohumlama = null;
  const tp = sablon?.tohumlama_plani;
  if(tp && typeof tp === 'object' &&
     Number.isInteger(Number(tp.gun_ofset)) && Number(tp.gun_ofset) >= 0 &&
     /^([01][0-9]|2[0-3]):[0-5][0-9]/.test(String(tp.planned_time || ''))){
    tohumlama = { gun_ofset: Number(tp.gun_ofset), planned_time: String(tp.planned_time).slice(0, 5) };
  }
  return { gunler, tohumlama };
}

// ── TOPLU GÖNDERİM (FORM-SUBMIT-01 zinciri) ──
// Sunucu guard aynası: aynı hayvan + aynı hastalık + status='active' vaka varsa
// hayvan atlanacak demektir (cases.animal_id/disease_id/status alanlarıyla
// birebir). Saf, DOM'suz — IndexedDB ucuz ön-kontrol; sunucu guard'a
// dokunulmaz (çifte emniyet).
function bcMukerrerBul(hayvanlar, cases, diseaseId){
  if(!diseaseId) return [];
  return (hayvanlar || []).filter(h =>
    h?.id && (cases || []).some(c =>
      c.animal_id === h.id && c.disease_id === diseaseId && c.status === 'active'
    )
  ).map(h => ({ id: h.id, kupe: h.kupe }));
}

// V2.1 — tohumlama çakışma uyarısı (owner kararı: UI-only, NON-BLOCKING).
// Seçili hayvanlardan OPEN gorev_log kaydı olanları bulur: gorev_tipi=
// 'TOHUMLAMA_PLANLI' (harf duyarsız — A1 denetim bulgusu: kaynak/path
// çeşitliliği) + tamamlandi falsy + iptal falsy (kodbase konvansiyonu,
// forms.js:2372 '!tamamlandi && !iptal' aynası). Uyarı yalnız openConfirm
// listesine satır ekler — onay akışı sürer; sunucu per-case soft-skip
// (yalnız 'Bu vakada zaten açık bir planlı tohumlama var' duplikelerini
// atlar) semantiği DEĞİŞMEZ. Saf, DOM'suz.
/**
 * Verilen hayvan ve görev listelerinden, planlı tohumlama görevi olan, tamamlanmamış ve iptal edilmemiş olanları filtreleyip döndürür.
 * @param {Array} hayvanlar Filtreleme yapılacak hayvan kayıtlarının bulunduğu dizi.
 * @param {Array} gorevler Hayvanlara atanan görevlerin bulunduğu dizi.
 * @returns {Array} Planlı tohumlama görevi bulunan hayvanların ID, kupe ve hedef tarih bilgilerini içeren nesnelerden oluşan dizi.
 */
function bcTohumCakismaBul(hayvanlar, gorevler){
  return (hayvanlar || []).filter(h =>
    h?.id && (gorevler || []).some(gt =>
      gt?.hayvan_id === h.id &&
      !gt.tamamlandi && !gt.iptal &&
      String(gt.gorev_tipi || '').toUpperCase() === 'TOHUMLAMA_PLANLI'
    )
  ).map(h => {
    const gt = (gorevler || []).find(gt =>
      gt?.hayvan_id === h.id &&
      !gt.tamamlandi && !gt.iptal &&
      String(gt.gorev_tipi || '').toUpperCase() === 'TOHUMLAMA_PLANLI'
    );
    return { id: h.id, kupe: h.kupe, tarih: gt?.hedef_tarih ?? null };
  });
}

// V2.1 — uyarı satırı kısa tarih: 'YYYY-MM-DD' → 'DD.AA'; boş/geçersiz → '—'.
// Saf, DOM'suz.
/**
 * ISO 8601 formatındaki (YYYY-MM-DD) tarih stringini "GG.AA" (Gün.Ay) formatına dönüştürür.
 * @param {string} iso ISO 8601 formatında bir tarih stringi (örn: "2023-10-05").
 * @returns {string} "GG.AA" formatında tarih stringi veya geçersiz giriş için "—".
 */
function bcTarihKisa(iso){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}` : '—';
}

// V2.2.2 (W16) — çakışma radyosu kararı (saf): tohumlama İSTENİYOR ve en az
// bir çakışan hayvan varsa openConfirm opts.radyolar yapılandırması; aksi
// halde null (radyo gösterilmez). Varsayılan 'atla' — MUHAFAZAKÂR (eski plan
// korunur; sahip kararı 2026-09-06). Değer kümesi W15 RPC sözleşmesi:
// p_tohumlama_cakisma ∈ {'ekle','uzerine_yaz','atla'}.
/**
 * Tohum isteği ve çakışanlar dizisi verildiğinde, çakışma yönetimi seçeneklerini döndürür.
 * @param {boolean} tohumIste Tohum isteğinin var olup olmadığını belirten bayrak.
 * @param {Array} cakisanlar Çakışan öğelerden oluşan dizi.
 * @returns {Object|null} Seçenekler objesi (isim, varsayilan, secenekler) veya geçerli parametreler yoksa null.
 */
function bcCakismaRadyosu(tohumIste, cakisanlar){
  if(!tohumIste || !(cakisanlar || []).length) return null;
  return {
    isim: 'cakisma',
    varsayilan: 'atla',
    secenekler: [
      { deger: 'uzerine_yaz', etiket: 'Üzerine yaz — eski plan iptal, yenisi planlanır' },
      { deger: 'atla',        etiket: 'Atla — eski plan kalır, yenisi açılmaz' },
    ],
  };
}

// V2.2.2 (W16) — radyo sonucu → payload değeri (saf). Radyo gösterilmediyse
// veya seçim RPC değer kümesinden değilse 'ekle' — eski davranış birebir.
/**
 * Radyo değişkeni tanımlıysa ve seçim 'uzerine_yaz' veya 'atla' ise seçimi, değilse 'ekle' değerini döndürür.
 * @param {boolean} radyoVar Radyo değişkeninin var olup olmadığını belirten değer.
 * @param {string} secim Seçim değeri ('uzerine_yaz', 'atla' veya 'ekle').
 * @returns {string} Seçim değeri veya varsayılan olarak döndürülen 'ekle' değeri.
 */
function bcCakismaPayloadDegeri(radyoVar, secim){
  return (radyoVar && (secim === 'uzerine_yaz' || secim === 'atla')) ? secim : 'ekle';
}

// vaka_toplu_ac jsonb sonucunu render satırlarına çevirir:
// acilan→{tip:'ok',kupe}, atlanan→{tip:'atlanan',kupe,mesaj},
// hatalar→{tip:'hata',kupe,mesaj}. Sabit sıra: acilan → atlanan → hatalar.
// V1.1: manuel yol acilan[i].manuel.seans_sayisi → ok satırına ilacSayisi
// olarak taşınır (yoksa anahtar hiç eklenmez — eski sözleşme korunur).
// V1.2: acilan[i].tohumlama → ok satırına tohumlamaOlustu:true YA DA
// tohumlamaSebep:<sebep> olarak taşınır (additive — tohumlama yoksa anahtar yok).
// V2.2.1 (W14): acilan[i].hayvan_id + atlanan[i].hayvan_id → hayvanId
// (additive; yoksa anahtar yok — satır hayvan kartına yönlendirilir).
// V2.2.2 (W16): acilan[i].tohumlama.uzerine_yazildi → uzerineYazildi
// (additive — üzerine yazma yoksa anahtar yok; W15 RPC sözleşmesi).
// hata satırları KASTEN haritalanmaz (inert): hata durumunda kart açılmaz.
// Saf, DOM'suz.
/**
 * Verilen sonuç nesnesindeki 'acilan', 'atlanan' ve 'hatalar' listelerini işleyerek
 * her bir kayıt için tip, kupe, ilacSayisi, gunSayisi, tohumlama durumu,
 * üzerine_yazildi tarihleri, hayvanId ve mesaj gibi alanları içeren satır dizisi döndürür.
 * @param {Object} result İşlenecek sonuç nesnesi; 'acilan', 'atlanan' ve 'hatalar' anahtarları içeren alt diziler barındırabilir.
 * @returns {Array} İşlenmiş satırlardan oluşan dizi.
 */
function bcSonucSatirlari(result){
  const r = result || {};
  const satirlar = [];
  (r.acilan  || []).forEach(a => {
    const satir = { tip: 'ok', kupe: a.kupe };
    // V1.1: manuel.seans_sayisi → ilacSayisi; V2: manuel.gun_sayisi → gunSayisi
    // (additive — alan yoksa anahtar hiç eklenmez, eski sözleşme korunur)
    const m = a.manuel;
    if(m && typeof m.seans_sayisi === 'number') satir.ilacSayisi = m.seans_sayisi;
    if(m && typeof m.gun_sayisi === 'number') satir.gunSayisi = m.gun_sayisi;
    const th = a.tohumlama;
    if(th && th.olustu === true) satir.tohumlamaOlustu = true;
    else if(th && th.olustu === false && th.sebep) satir.tohumlamaSebep = th.sebep;
    // V2.2.2 (W16): üzerine yazılan eski planlar (W15 RPC uzerine_yazildi
    // tarih dizisi) — ADDITIVE: dizi yoksa/boşsa anahtar hiç eklenmez.
    if(th && th.olustu === true && Array.isArray(th.uzerine_yazildi) && th.uzerine_yazildi.length){
      satir.uzerineYazildi = th.uzerine_yazildi;
    }
    if(a.hayvan_id != null) satir.hayvanId = a.hayvan_id;
    satirlar.push(satir);
  });
  (r.atlanan || []).forEach(a => {
    const satir = { tip: 'atlanan', kupe: a.kupe, mesaj: a.mesaj };
    if(a.hayvan_id != null) satir.hayvanId = a.hayvan_id; // V2.2.1 additive
    satirlar.push(satir);
  });
  // hata satırı hayvanId TAŞIMAZ (V2.2.1 — kasıtlı inert)
  (r.hatalar || []).forEach(h => satirlar.push({ tip: 'hata',    kupe: h.kupe, mesaj: h.mesaj }));
  return satirlar;
}

// V2 — manuel ok-satırı metin eki: manuel {gun_sayisi, seans_sayisi} →
// ' + N gün · M ilaç'; yalnız seans varsa eski ' + M ilaç' fallback; ikisi de
// yoksa '' (ek yok). Saf, DOM'suz.
/**
 * Manuel nesnesindeki 'gun_sayisi' ve 'seans_sayisi' alanlarını kontrol ederek
 * ilgili değerlerin sayısal olup olmadığını doğrular ve uygun formatta bir string döndürür.
 * @param {Object} manuel Manuel nesnesi; 'gun_sayisi' ve 'seans_sayisi' alanlarını içerebilir.
 * @returns {string} Hem gün hem ilaç varsa " + X gün · Y ilaç", sadece ilaç varsa " + Y ilaç", yoksa boş string.
 */
function bcManuelSatirEki(manuel){
  const m = manuel || {};
  const gun = typeof m.gun_sayisi === 'number' ? m.gun_sayisi : null;
  const ilac = typeof m.seans_sayisi === 'number' ? m.seans_sayisi : null;
  if(gun !== null && ilac !== null) return ` + ${gun} gün · ${ilac} ilaç`;
  if(ilac !== null) return ` + ${ilac} ilaç`;
  return '';
}

// V2.1 — bantlı sonuç düzeni (owner-approved 'renkli grup bantları').
// bcSonucSatirlari satırlarını üç banda gruplar: 'Açılan (N)' → green,
// 'Atlanan (N)' → amber, 'Hata (N)' → red; sabit sıra; boş grup → bant
// YOK (eski tek-satır 'Toplam X · Açılan Y · …' özeti KALDIRILDI —
// sayaçlar bant başlıklarında). Satır dili dashboard aband gövdesiyle
// aynı: .arow > .arow-left > .arow-id (bold küpe/mesaj) + .arow-sub
// (gri detay — js/ui.js:329 kritik stok bandı dili). Uzun listeler için
// gövde içi kaydırma kutusu (max-height:220px + overflow-y:auto —
// index.html bc-ilac-blok / ac-box konvansiyonu). Ok-satır ekleri
// V1.1/V1.2/V2 davranışını birebir korur; opts = { acilan: res.acilan,
// tohumIste, tohumSaat } — şablon gün sayısı satırlarda taşınmadığından
// acilan[i] hizalaması burada yapılır (eski ai sayaç aynası). band()
// global'i js/ui.js:68'den gelir (ui.js forms.js'ten önce yüklenir).
// V2.2.1: hayvanId'lı satır data-action="bc-sonuc-hayvan" taşır — dokunuş
// m-bulk-case'i kapatıp hayvan kartını açar (handlers.js).
// Saf, DOM'suz.
/**
 * Satırları (ok, atlanan, hata) gruplayarak HTML bantları oluşturur;
 * açılanlar için tohumlama ve şablon bilgilerini, atlananlar/hatalar için mesajları ekler;
 * hayvanId içeren satırlara tıklanabilirlik ve veri atributları ekler.
 * @param {Array} satirlar İşlenecek satır dizisi.
 * @param {Object} opts Seçenekler objesi (acilan, tohumIste, tohumSaat).
 * @returns {String} Gruplanmış satırları içeren HTML stringi.
 */
function bcSonucBantlari(satirlar, opts){
  const o = opts || {};
  const acilanlar = o.acilan || [];
  const tohumIste = !!o.tohumIste;
  const tohumSaat = o.tohumSaat || '08:00';
  const gruplar = [
    { tip: 'ok',      cls: 'green', baslik: 'Açılan',  rows: [] },
    { tip: 'atlanan', cls: 'amber', baslik: 'Atlanan', rows: [] },
    { tip: 'hata',    cls: 'red',   baslik: 'Hata',    rows: [] },
  ];
  let ai = 0;
  (satirlar || []).forEach(s => {
    const grup = gruplar.find(x => x.tip === s.tip);
    if (!grup) return;
    let idHtml = '', subHtml = '';
    if (s.tip === 'ok') {
      const a = acilanlar[ai++];
      const gun = a?.sablon?.gun_sayisi;
      const manuelEk = bcManuelSatirEki(a?.manuel);
      const sablonEk = manuelEk ? '' : (gun ? ` + ${gun} gün şablon` : '');
      // V2.2.2 (W16) — üzerine yazma gerçekleştiyse eski plan tarihleri eki
      // (' (üzerine yazıldı: eski DD.MM[, DD.MM])'); yoksa ek YOK (eski dil).
      const uzerineEk = (s.tohumlamaOlustu === true && Array.isArray(s.uzerineYazildi) && s.uzerineYazildi.length)
        ? ` (üzerine yazıldı: eski ${s.uzerineYazildi.join(', ')})` : '';
      const tohumEk = (s.tohumlamaOlustu === true)
        ? ` · 🐄 tohumlama ${tohumSaat}${uzerineEk}`
        : (s.tohumlamaSebep && tohumIste ? ` · ⏭ tohumlama: ${s.tohumlamaSebep}` : '');
      idHtml = `✅ ${escAttr(s.kupe)}`;
      subHtml = `vaka açıldı${manuelEk}${sablonEk}${tohumEk}`;
    } else if (s.tip === 'atlanan') {
      idHtml = `⏭ ${escAttr(s.kupe)}`;
      subHtml = esc(s.mesaj || 'atlandı');
    } else {
      idHtml = `❌ ${esc(s.mesaj || 'hata')}`;
    }
    // V2.2.1 (W14) — hayvanId'lı satır hayvan kartına gider: data-action
    // delege dili (events.js) + data-hayvan-id (escAttr disiplini) +
    // cursor:pointer + satır ucu '›' ipucu. hayvanId'siz satır inert kalır.
    const tiklanabilir = !!s.hayvanId;
    const rowAttrs = tiklanabilir
      ? ` style="cursor:pointer" data-action="bc-sonuc-hayvan" data-hayvan-id="${escAttr(s.hayvanId)}"`
      : ' style="cursor:default"';
    const ucHtml = tiklanabilir ? '<span style="color:var(--ink3);font-size:.9rem;flex-shrink:0;line-height:1">›</span>' : '';
    grup.rows.push(
      `<div class="arow"${rowAttrs}><div class="arow-left">` +
      `<div class="arow-id" style="font-size:.8rem">${idHtml}</div>` +
      (subHtml ? `<div class="arow-sub" style="font-size:.72rem">${subHtml}</div>` : '') +
      `</div>${ucHtml}</div>`
    );
  });
  return gruplar
    .filter(x => x.rows.length)
    .map(x => band(x.cls, `${x.baslik} (${x.rows.length})`,
      `<div style="max-height:220px;overflow-y:auto">${x.rows.join('')}</div>`))
    .join('');
}

// Toplu vaka gönderimi — submitCase:590 zincirinin N-hayvan aynası:
// online-only guard → seçim/hastalık doğrulaması → IndexedDB mükerrer
// ön-kontrol (openConfirm) → tek rpc('vaka_toplu_ac') → bc-sonuc bant
// render → pullTables(submitCase seti). Modal KAPANMAZ — kullanıcı sonuç
// listesini gözden geçirir; form sıfırlanmaz (chips kalır).
/**
 * Seçili hayvanları doğrulayarak toplu vaka açma işlemini gerçekleştirir.
 * İnternet bağlantısı, hayvan sayısı, hastalık seçimi, kısır hayvan durumu,
 * tarih uygunluğu, tohumlama ayarları ve çakışma kontrolleri gibi ön koşulları kontrol eder.
 * Uygun olmayan kayıtları filtreler, sunucuya istek gönderir ve sonuçları UI'da gösterir.
 * @param {HTMLElement} btn Tıklanma olayını tetikleyen buton elemanı.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülür.
 * @rpc vaka_toplu_ac
 * @tablo cases (tazeleme), diseases (tazeleme), drug_administrations (tazeleme), drugs (tazeleme), gorev_log (tazeleme), islem_log (tazeleme), kizginlik_log (tazeleme), stok_hareket (tazeleme), stok (tazeleme), treatment_day_uygulamalar (tazeleme), treatment_days (tazeleme)
 */
async function submitBulkCase(btn, acModalOverride){
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  let liste = globalThis._bcHayvanlar || [];
  if (!liste.length) { toast('⚠️ En az bir hayvan seçin', true); return; }
  if (liste.length > 200) { toast('⚠️ En fazla 200 hayvan', true); return; }
  const diseaseId = v('bc-disease-id');
  if (!diseaseId) { toast('⚠️ Hastalık seçin', true); return; }

  // cila2 C1: OVSYNC-aile hastalığında kısır işaretli hayvanlar AÇILAMAZ
  // (DB 000018 fail-closed) — istemci aynası: kısır olanları düşür, bildir.
  const bcOvsyncIds = await _ovsyncAileHastalikIdSet();
  if (bcOvsyncIds.has(diseaseId)) {
    const kisirli = liste.filter(h => h.kisir);
    if (kisirli.length) {
      liste = liste.filter(h => !h.kisir);
      toast(`⚠️ ${kisirli.length} kısır işaretli hayvan atlandı — Ovsync protokolü açılamaz`, true);
      if (!liste.length) return;
    }
  }

  // V1.1/V2 manuel çoklu gün yolu — toplayıcı hatalıysa ilk hata toast'lanır
  // ve akış durur; kalem varsa p_items yolu açılır (p_sablon_id null —
  // karşılıklı dışlama; kalem state'e girerken UI zaten Şablonsuz'a çeker).
  // p_items Gün-KEYED (RPC v4, V2.1): [{gun, kalemler:[{..., saat}]}] —
  // kalem.saat HER ZAMAN seans saatini taşır (gün-düzlemi saat gönderilmez).
  const sec = bcGunlardenItems();
  if (sec.hatalar.length) { toast('⚠️ ' + sec.hatalar[0], true); return; }
  const manuelVar = sec.items.length > 0;

  // V1.2 — planlanan tedavi tarihi (boş → null = bugün); geçmiş tarih erken red
  // (sunucu da reddeder: 'Geçmiş tarih planlanamaz' — istemci aynası).
  let tarih = bcTarihDeger() || null; // V2.3-W20: kanonik ISO (görüntü TR — asla gönderilmez)
  if (tarih && bcGecmisPlanTarihiMi(tarih, bugun())) {
    toast('⚠️ Geçmiş tarih planlanamaz', true);
    return;
  }
  // N4-F1 V4: OVSYNC şablon (+manuel plansız) + bayrak açıksa soru;
  // TREN p_tarih'i tren gününe çeker, Vazgeç RPC'siz döner.
  let ovsyncSoruV4 = false;
  try{ ovsyncSoruV4 = !manuelVar && await _ovsyncKancaDurumu({ sablonId: globalThis._bcSeciliSablonId || null }); }catch(e){ ovsyncSoruV4 = false; }
  if (ovsyncSoruV4) {
    let sor4 = null;
    try{ sor4 = await _ovsyncKancaSor(null, acModalOverride); }catch(e){ sor4 = null; }
    if (!sor4) return;
    if (sor4.secim === 'TREN' && sor4.tarih) tarih = sor4.tarih;
  }

  // V1.2/V2 — tohumlama isteği: blok DAIMA görünür; kutu yalnız AKTİF modda
  // (en az bir dişi seçili) okunur. Disabled moddan değer OKUNMAZ (erkek/boş
  // listede istek yok sayılır); işaret durumu korunur ama gönderilmez.
  const tohumMod = bcTohumBlokDurumu(liste).mod;
  const tohumChkEl = g('bc-tohum');
  const tohumIste = !!(tohumMod === 'aktif' && tohumChkEl && tohumChkEl.checked);
  if (tohumIste && saatYarimMi('bc-tohum-saat')) return;
  const tohumGun = tohumIste
    ? Math.max(0, Math.min(365, Number.parseInt(v('bc-tohum-gun'), 10) || 0))
    : 0;
  const tohumSaat = tohumIste ? ((v('bc-tohum-saat') || '').trim() || '08:00') : '08:00';

  // Mükerrer ön-kontrol: seçili hayvanlar × disease × status='active' (IndexedDB)
  let cases = [];
  try { cases = await idbGetAll('cases'); } catch { cases = []; }
  const dups = bcMukerrerBul(liste, cases, diseaseId);

  // V1.2 — tohumlama uygunluk ön-kontrolü (hedef = p_tarih + gün ofseti;
  // gebe kontrolü istemcide YOK — sunucu teyitli, onay metninde belirtilir).
  const uygunsuz = tohumIste
    ? bcTohumUygunOlmayanlar(liste, bcTohumHedefTarih(tarih, tohumGun))
    : [];

  // V2.1 — tohumlama çakışma ön-kontrolü (UI-only, non-blocking): seçili
  // hayvanlarda OPEN planlı tohumlama görevi var mı (IndexedDB gorev_log)?
  let gorevler = [];
  try { gorevler = await idbGetAll('gorev_log'); } catch { gorevler = []; }
  const tohumCakisan = tohumIste ? bcTohumCakismaBul(liste, gorevler) : [];

  // V2.2.2 (W16) — çakışma radyosu: yalnız tohumlama isteniyor VE çakışan
  // hayvan varken onay diyaloğunda 'üzerine yaz / atla' seçimi sunulur.
  // Varsayılan 'atla' (muhafazakâr). Seçim onay callback'inde yakalanır ve
  // rpc payload'ına p_tohumlama_cakisma olarak yazılır (radyosuz yol 'ekle').
  const cakismaRadyosu = bcCakismaRadyosu(tohumIste, tohumCakisan);
  let cakismaSecim = null; // 'uzerine_yaz' | 'atla' — onay radyosundan

  /**
   * Toplu vaka açma isteğini RPC üzerinden gönderir; dönen sonuçları renkli grup bantlarıyla gösterir, başarı/hata toast'ı basar, tabloları çeker ve arayüzü yeniden render eder. İşlem boyunca butonu devre dışı bırakır ve finally'de dinamik etikete döndürür.
   * @returns {Promise<void>} Sonuç bantlarının gösterilmesi, toast bildirimleri, pullTables/loadDrugsCache çağrıları ve renderSafe işlemleri tamamlandığında çözülen promise.
   * @rpc vaka_toplu_ac
   * @tablo cases (tazeleme), diseases (tazeleme), drug_administrations (tazeleme), drugs (tazeleme), gorev_log (tazeleme), islem_log (tazeleme), kizginlik_log (tazeleme), stok_hareket (tazeleme), stok (tazeleme), treatment_day_uygulamalar (tazeleme), treatment_days (tazeleme)
   */
  const gonder = async () => {
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Gönderiliyor…'; }
    try {
      // rpc() hata ve ok:false'ta throw eder (e.data gövdeyi taşır) —
      // buraya gelen res her zaman ok:true gövdesidir; if (!res.ok) ÖLÜ KOD.
      // V1.2 — named args: p_tarih + tohumlama üçlüsü her yolda gönderilir.
      const res = await rpc('vaka_toplu_ac', {
        p_animal_ids: liste.map(h => h.id),
        p_disease_id: diseaseId,
        p_notes:      v('bc-notes') || null,
        ...(manuelVar
          ? { p_items: sec.items, p_sablon_id: null }
          : { p_sablon_id: globalThis._bcSeciliSablonId || null }),
        p_tarih:                tarih,
        p_tohumlama:            tohumIste,
        p_tohumlama_gun_offset: tohumGun,
        p_tohumlama_saat:       tohumSaat,
        // V2.2.2 (W16) — çakışma modu: radyo seçimi ('uzerine_yaz'|'atla')
        // ya da eski davranış ('ekle' — W15 RPC default güvencesi).
        p_tohumlama_cakisma:    bcCakismaPayloadDegeri(!!cakismaRadyosu, cakismaSecim),
      });

      // P10 D4: takip engelli satırlar (takip_acik[] — H5 satır 8 alan adları:
      // {hayvan_id, kupe, kod:'TAKIP_ACIK', muayene_tarihi, muayene_saat}) →
      // satır-bazlı onay listesi; retry onaylı alt kümeyle YENİ ÇAĞRI
      // (p_animal_ids = p_takip_onaylar = onaylılar — C2 imza).
      const takipSatirlari = (Array.isArray(res?.takip_acik) ? res.takip_acik : []).map(t => ({
        id: t.hayvan_id,
        kupe: t.kupe || '',
        tarih: t.muayene_tarihi || null,
        saat: t.muayene_saat || null,
        pgKarar: null,
      }));
      if (takipSatirlari.length && typeof _takipTopluSheet === 'function') {
        const takipRetry = async secilen => {
          const r2 = await rpc('vaka_toplu_ac', {
            p_animal_ids: secilen,
            p_disease_id: diseaseId,
            p_notes: v('bc-notes') || null,
            ...(manuelVar
              ? { p_items: sec.items, p_sablon_id: null }
              : { p_sablon_id: globalThis._bcSeciliSablonId || null }),
            p_tarih:                tarih,
            p_tohumlama:            tohumIste,
            p_tohumlama_gun_offset: tohumGun,
            p_tohumlama_saat:       tohumSaat,
            p_tohumlama_cakisma:    bcCakismaPayloadDegeri(!!cakismaRadyosu, cakismaSecim),
            p_takip_onaylar:        secilen,
          });
          const satirlar2 = bcSonucSatirlari(r2);
          const sonucEl = g('bc-sonuc');
          if (sonucEl) {
            sonucEl.innerHTML = bcSonucBantlari(satirlar2, { acilan: r2.acilan || [], tohumIste, tohumSaat });
            sonucEl.style.display = 'block';
          }
          if ((r2.basari || 0) > 0) toast(`✅ ${r2.basari} vaka açıldı`);
          await pullTables(['cases','diseases','drugs','kizginlik_log','islem_log','treatment_days','treatment_day_uygulamalar','drug_administrations','stok','stok_hareket','gorev_log']).catch(console.warn);
          renderSafe();
          return r2;
        };
        _takipTopluSheet(takipSatirlari, takipRetry);
      }

      // V2.1 — bantlı sonuç düzeni (owner-approved): bcSonucSatirlari
      // satırları renkli grup bantlarına bağlanır (Açılan green → Atlanan
      // amber → Hata red); sayaçlar bant başlıklarında — eski tek-satır
      // özet ('Toplam X · Açılan Y · …') kaldırıldı. Başarı toast'ı aynı.
      // V2.2.1 — tıklanabilir satır varsa band altına dokunma ipucu.
      const satirlar = bcSonucSatirlari(res);
      const sonuc = g('bc-sonuc');
      if (sonuc) {
        const dokunIpucu = satirlar.some(s => s.hayvanId)
          ? '<div style="margin-top:6px;font-size:.72rem;color:var(--ink3);text-align:center">👆 Hayvana gitmek için satıra dokun</div>'
          : '';
        sonuc.innerHTML = bcSonucBantlari(satirlar, {
          acilan: res.acilan || [],
          tohumIste,
          tohumSaat,
        }) + dokunIpucu;
        sonuc.style.display = 'block';
      }

      const basari = res.basari || 0;
      if (basari > 0) toast(`✅ ${basari} vaka açıldı`);
      else toast('⚠️ Hiç vaka açılamadı — listeye bakın', true);

      // submitCase:629 pull setinin aynısı (RPC-WRITE-01); pull/cache hatası
      // başarıyı maskelemesin — uyarı sadece console'a
      await pullTables(['cases','diseases','drugs','kizginlik_log','islem_log','treatment_days','treatment_day_uygulamalar','drug_administrations','stok','stok_hareket','gorev_log']).catch(console.warn);
      _drugsCache = [];
      await loadDrugsCache().catch(console.warn);
      renderSafe();
    } catch (e) {
      toast(getUserMessage(e), true);
    } finally {
      // V1.1 — sabit etiket değil AKTİF dinamik etikete dön (manuel/şablon modu)
      if (btn) { btn.disabled = false; btn.textContent = bcButonMetni(); }
    }
  };

  // V1.2 — BİRLEŞİK uyarı onayı: mükerrer aktif vaka + tohumlama çakışması
  // (V2.1) + tohumlama uygunsuzleri TEK openConfirm'de. Çakışma NON-BLOCKING:
  // 'yenisi de açılacak' — onay akışı sürer; sunucu yalnız aynı-vaka
  // duplikelerini atlar.
  // V2.2.2 — çakışan hayvanlar varsa uyarı satırları KALIR (per-hayvan durumu
  // açıklar) ve diyaloğa çakışma radyosu eklenir ('Üzerine yaz' = eski İPTAL /
  // 'Atla' = eski kalır); Onayla callback'i seçilen değeri yakalar.
  const uyariSatirlari = [
    ...dups.map(d => `• ${d.kupe} — zaten aktif vaka — atlanacak`),
    ...tohumCakisan.map(t => `• ${t.kupe} — açık planlı tohumlaması var (${bcTarihKisa(t.tarih)}) — yenisi de açılacak`),
    ...uygunsuz.map(u => `• ${u.kupe} — ${u.sebep} — tohumlaması atlanacak`),
  ];
  if (uyariSatirlari.length) {
    // Planlı aşı tekrar uyarısı (forms.js:1400) openConfirm deseni —
    // desc textContent ile basılır, HTML kaçış gerektirmez
    openConfirm('⚠️ Uyarılar',
      uyariSatirlari.join('\n') + '\n\nDevam edilsin mi?',
      (secim) => { cakismaSecim = secim; return gonder(); },
      cakismaRadyosu ? { radyolar: cakismaRadyosu } : undefined);
    return;
  }
  await gonder();
}

// ── ABORT ────────────────────────────────────
/**
 * İnternet bağlantısı kontrolü yapılarak, kullanıcı onayıyla belirli bir hayvan için abort veya erken doğum kaydı oluşturur.
 * Abort tarihini kullanıcıdan alır (boş bırakılırsa bugünün tarihi kullanılır), tarih formatını ve tohumlama tarihine göre geçerliliğini kontrol eder.
 * Geçerli ise 'tohumlama_abort' RPC çağrısı yapar, işlem logunu günceller, arayüzü yeniden render eder ve detay sayfasını açar.
 * @param {string} hayvanId Abort işlemi yapılacak hayvanın ID'si.
 * @param {string} tohId İlgili tohumlama kaydı (pregnancy) ID'si.
 * @returns {Promise<void>} Abort kaydı başarıyla oluşturulursa undefined döndürür, hata durumunda hata mesajı gösterir.
 * @rpc tohumlama_abort
 * @tablo hayvanlar (tazeleme), islem_log (tazeleme), tohumlama (okuma), tohumlama (tazeleme)
 */
async function abortKaydet(hayvanId, tohId) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  if (!confirm('Bu hayvanda abort / erken doğum mu oldu? Gebelik kaydı kapatılacak.')) return;
  // B14: Cancel (null) ile boş-OK ayrıtılır — Cancel akışı tamamen iptal eder.
  // Eskiden Cancel yine de bugün tarihiyle abort kaydediyordu.
  const bugunTr = bugun();
  const rawTarih = prompt('Abort tarihi (YYYY-AA-GG, boş=bugün):', bugunTr);
  if (rawTarih === null) return;
  const tarihGirdi = rawTarih.trim();
  let abortTarihi = bugunTr;
  if (tarihGirdi && !/^\d{4}-\d{2}-\d{2}$/.test(tarihGirdi)) {
    toast('⚠️ Abort tarihi formatı hatalı (YYYY-AA-GG)', true);
    return;
  }
  if (tarihGirdi) abortTarihi = tarihGirdi;
  // B14: ileri tarih ve tohumlamadan önce tarih reddi — bozuk VWP/sessiz ankrajı
  // önler (2027 yazımı "-354 gün" gibi anlamsız uyarılar üretiyordu)
  if (abortTarihi > bugunTr) { toast('⚠️ Abort tarihi ileri tarih olamaz', true); return; }
  const tohKayit = (await getData('tohumlama', t => t.id === tohId))[0];
  if (tohKayit?.tarih && abortTarihi < tohKayit.tarih) {
    toast(`⚠️ Abort tarihi tohumlama tarihinden önce olamaz (${fmtTarih(tohKayit.tarih)})`, true);
    return;
  }
  const notlar = prompt('Abort detayı (opsiyonel):') || '';
  try {
    // Yeni tohumlama_abort RPC kullan (islem_log kaydı oluşturur)
    const result = await rpc('tohumlama_abort', {
      p_tohumlama_id:  tohId,
      p_notlar:        notlar || null,
      p_abort_tarihi:  abortTarihi,
    });
    toast('✅ Abort kaydedildi, gebelik kapatıldı');
    await pullTables(['tohumlama','hayvanlar','islem_log']);
    renderSafe();
    openDet(hayvanId, _detAcik()); // kart-tazeleme T3: kart zaten açıksa yerinde tazele (keepTab), kapalıysa ilk açış
  } catch (e) { toast('❌ Abort kaydedilemedi: ' + (e?.message || getUserMessage(e)), true); }
}

// ── HAYVAN NOTU EKLE ─────────────────────────
/**
 * İnternet bağlantısı kontrolü yapılarak, belirtilen hayvan ID'si için girilen notu kaydeden,
 * arayüzü temizleyen ve ilgili hayvan detayını açan asenkron fonksiyondur.
 * @param {string} hayvanId Kaydedilecek notun bağlanacağı hayvanın benzersel kimliği.
 * @param {HTMLElement} btn Kayıt işlemi sırasında devre dışı bırakılacak ve metni güncellenecek buton elemanı.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen Promise.
 * @rpc hayvan_not_ekle
 * @tablo hayvanlar (tazeleme)
 */
async function hayvanNotEkle(hayvanId, btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const notText = (g('not-input')?.value || '').trim();
  if (!notText) { toast('Not yazın', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    await rpc('hayvan_not_ekle', { p_hayvan_id: hayvanId, p_not: notText });
    toast('✅ Not kaydedildi');
    closeM('m-not');
    cl('not-input');
    pullTables(['hayvanlar']).then(renderSafe).catch(console.warn);
    openDet(hayvanId, _detAcik()); // kart-tazeleme T3: kart zaten açıksa yerinde tazele (keepTab), kapalıysa ilk açış
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Not Ekle'; } }
}

/**
 * Belirtilen hayvan ID'si ve kupe bilgisi ile not ekleme modalını açar,
 * modal başlığını günceller, gizli alanı doldurur ve modalı görünür kılar.
 * @param {string} hayvanId - Not eklenecek hayvanın ID'si.
 * @param {string} kupe - Modal başlığına eklenecek kupe bilgisi.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function openNotModal(hayvanId, kupe) {
  g('not-hid').value = hayvanId;
  g('not-title').textContent = `📝 Not Ekle — ${kupe}`;
  cl('not-input');
  openM('m-not');
}

// ── SÜRÜDEN ÇIKIŞ ────────────────────────────
/**
 * Çıkış onayını işler; hayvanın durumunu günceller, ilgili verileri sunucuya gönderir ve arayüzü temizler.
 * @param {HTMLElement} btn Onay butonu referansı; işlem sırasında devre dışı bırakılır ve işlem sonrası tekrar aktif edilir.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen Promise.
 * @rpc cikis_yap
 * @tablo gorev_log (tazeleme), hayvanlar (tazeleme), protokol_instance (tazeleme)
 */
async function submitCikis(btn) {
  const expected = parseInt(g('cx-math-ok').value);
  const given    = parseInt(g('cx-math-ans').value);
  if (isNaN(given) || given !== expected) { toast('⚠️ Hatalı onay cevabı', true); return; }
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const hayvanId  = g('cx-hid').value;
  const cxTip     = g('cx-tip').value;           // 'Satıldı' | 'Kesildi' | 'Öldü' | 'Kayıp'
  const tarih     = g('cx-tarih').value;
  const sebep     = g('cx-sebep').value.trim();
  const fiyat     = Number.parseFloat(g('cx-fiyat').value) || null;
  if (fiyat !== null && fiyat < 0) { toast('⚠️ Satış fiyatı negatif olamaz', true); return; }
  // M-11 fix: cikis_yap RPC artık 4 ayrı tip kabul ediyor (eskiden Kesildi/Öldü/Kayıp
  // hepsi 'olum'a sıkıştırılıyordu, rapor/audit'te ayrım kayboluyordu).
  const RPC_TIP_MAP = { 'Satıldı': 'satis', 'Kesildi': 'kesim', 'Öldü': 'olum', 'Kayıp': 'kayip' };
  const rpcTip    = RPC_TIP_MAP[cxTip] || 'olum';
  if (!tarih) { toast('Tarih zorunlu', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const hayvan = getState('animals').find(a => a.id === hayvanId);
    if (!hayvan) { toast('Hayvan bulunamadı', true); return; }

    // Küpeyi localStorage'a kaydet — çıkan hayvan view'dan düşünce UUID görünmesin
    try {
      const cache = JSON.parse(localStorage.getItem('ege_exited_kupe') || '{}');
      cache[hayvanId] = getDisplayKupe(hayvan);
      localStorage.setItem('ege_exited_kupe', JSON.stringify(cache));
    } catch(_) {}

    await rpc('cikis_yap', {
      p_hayvan_id:    hayvanId,
      p_cikis_tipi:   rpcTip,
      p_cikis_tarihi: tarih,
      p_cikis_sebebi: sebep || cxTip || null,
      p_satis_fiyati: rpcTip === 'satis' ? fiyat : null,
    });

    toast(`✅ ${getDisplayKupe(hayvan)} sürüden çıkarıldı (${cxTip})`);
    closeM('m-cikis');
    closeDet();
    pullTables(['hayvanlar','gorev_log','protokol_instance']).then(renderSafe).catch(console.warn);
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '🚪 Çıkışı Onayla'; } }
}

// ── SÜTTEN KESME ─────────────────────────────
// Süt içen buzağı seti: aktif + kesilmemiş + (grup 'Buzağı' içerir VEYA yaş ≤ 180g)
// Saf katman helpers.js'te (sutIcenBuzagiSec) — dashboard kartı sayacıyla tek kaynak.
/**
 * Süte hayvanlar arasından süte inen buzağıları seçip döndürür.
 * @returns {Array} Seçilen süte inen buzağı kayıtlarından oluşan dizi.
 */
function _sutIcenBuzagilar() {
  return sutIcenBuzagiSec(getState('animals'));
}
// Kesim eşiği: protokol_ayar 'sutten_kesme_gun' (varsayılan 60)
/**
 * Protokol ayarlarından 'sutten_kesme_gun' anahtarına karşılık gelen değeri alarak sütten kesme gününü belirler.
 * Eğer bu ayar bulunamazsa varsayılan olarak 60 gün döndürür.
 * @returns {number} Sütten kesme günü sayısı.
 */
function suttenKesmeEsigi() {
  return +(getState('protokol_ayar')?.find(x => x.anahtar === 'sutten_kesme_gun')?.deger ?? 60);
}
/**
 * Süt içen buzağıları 'sk-liste' elementine seçim listesi olarak render eder; özet satırını günceller ve isteğe bağlı filtre metnine göre küpe numarasına göre süzer.
 * @param {string} [filter] - Küpe numarasında arama yapmak için büyük/küçük harf duyarsız filtre metni; boş veya verilmediyse tüm buzağılar listelenir.
 * @returns {void} Hiçbir değer döndürmez; sonuçları DOM'a yazar ('sk-liste' elementi yoksa işlem yapılmaz).
 */
function renderBuzagiPicker(filter) {
  const liste = document.getElementById('sk-liste');
  if (!liste) return;
  const q = (filter || '').toLowerCase();
  const esik = suttenKesmeEsigi();
  const tum = _sutIcenBuzagilar();
  const hazir = suttenKesimeHazirSec(tum, esik);
  const ozet = document.getElementById('sk-ozet');
  if (ozet) ozet.innerHTML = hazir.length
    ? `<span style="color:var(--green3);font-weight:700">${hazir.length} buzağı kesim vakti</span> <span style="color:var(--ink3)">(≥ ${esik} gün) · toplam ${tum.length} süt içen</span>`
    : `<span style="color:var(--ink3)">Kesim vakti gelen yok (eşik ≥ ${esik} gün) · toplam ${tum.length} süt içen</span>`;
  const havuz = q ? tum.filter(a => (getDisplayKupe(a) || '').toLowerCase().includes(q)) : tum;
  const rows = suttenKesListeSirala(havuz, esik);
  if (!rows.length) { liste.innerHTML = '<div style="color:var(--ink3);padding:8px">Süt içen buzağı yok</div>'; return; }
  const hazirId = new Set(hazir.map(a => a.id));
  liste.innerHTML = rows.map(a => {
    const yas = yasHesapla(a.dogum_tarihi) || 'Yaş?';
    const vakti = hazirId.has(a.id);
    const rozet = vakti ? ' <span style="font-size:.66rem;font-weight:700;color:var(--green3);background:rgba(78,154,42,.14);border:1px solid rgba(78,154,42,.35);border-radius:999px;padding:1px 7px;margin-left:4px;white-space:nowrap">🍼 Kesim vakti</span>' : '';
    return `<label style="display:flex;align-items:center;gap:10px;padding:9px 4px;border-bottom:1px solid var(--card2);cursor:pointer;${vakti ? 'background:rgba(78,154,42,.07);' : ''}">
      <input type="checkbox" data-id="${a.id}" checked style="width:18px;height:18px">
      <div><div style="font-weight:700;font-size:.85rem">${esc(getDisplayKupe(a))}${rozet}</div>
      <div style="font-size:.72rem;color:var(--ink3)">${esc(a.irk || '—')} · ${yas}</div></div></label>`;
  }).join('');
}
function openSuttenKesModal() {
  if (!_sutIcenBuzagilar().length) { toast('Süt içen buzağı yok'); return; }
  const t = document.getElementById('sk-tarih'); if (t) t.value = bugun();
  const h = document.getElementById('sk-hatalar'); if (h) h.innerHTML = '';
  renderBuzagiPicker('');
  const ara = document.getElementById('sk-ara');
  if (ara) { ara.value = ''; ara.oninput = () => renderBuzagiPicker(ara.value); }
  openM('m-sutten-kes');
}
/**
 * '#sk-liste' içindeki tüm onay kutularını verilen duruma göre işaretler veya kaldırır.
 * @param {boolean} durum - Onay kutularının işaretli (true) veya işaretsiz (false) olacağı durum.
 * @returns {void} Döndürülecek bir değer yok.
 */
function skHepsiniSec(durum) {
  document.querySelectorAll('#sk-liste input[type=checkbox]').forEach(cb => cb.checked = durum);
}
/**
 * Seçili olan checkbox'ların ID'lerini alıp submitSuttenKes fonksiyonuna göndererek işlemi başlatır.
 * @param {HTMLElement} btn Tıklanan buton elemanı.
 * @returns {Promise<void>} İşlem tamamlandığında çözülür.
 */
async function skOnayla(btn) {
  const secili = [...document.querySelectorAll('#sk-liste input[type=checkbox]:checked')].map(cb => cb.dataset.id);
  await submitSuttenKes(secili, btn);
}
async function submitSuttenKes(hayvanIdList, btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  if (!hayvanIdList || !hayvanIdList.length) { toast('Hayvan seçilmedi', true); return; }
  const tarih = (document.getElementById('sk-tarih')?.value) || bugun();
  if (!confirm(`${hayvanIdList.length} buzağı ${tarih} tarihinde sütten kesilecek. Onaylıyor musunuz?`)) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const res = await rpc('buzagi_sutten_kesme_toplu', { p_hayvan_idler: hayvanIdList, p_tarih: tarih });
    if (res.ok && res.hata_sayisi === 0) {
      toast(`✅ ${res.basari} buzağı sütten kesildi`);
      closeM('m-sutten-kes');
    } else if (res.ok && res.hata_sayisi > 0) {
      toast(`⚠️ ${res.basari} başarılı, ${res.hata_sayisi} hatalı`, true);
      const hd = document.getElementById('sk-hatalar');
      if (hd) hd.innerHTML = res.hatalar.map(h => `<div style="color:var(--red);font-size:.72rem">• ${esc(h.hata)}</div>`).join('');
    } else {
      // RPC hata durumunda 'hata' değil 'hatalar' dizisi döner (B33)
      const hMsj = (res.hatalar && res.hatalar.length)
        ? res.hatalar.map(h => h.hata || h).join('; ')
        : (res.mesaj || res.hata || 'Bilinmeyen hata');
      toast(hMsj, true);
    }
    pullTables(['hayvanlar','gorev_log','protokol_instance']).then(renderSafe).catch(console.warn);
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '🍼 Sütten Kes'; } }
}
async function suttenKesTekil(hayvanId, btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const h = (getState('animals') || []).find(a => a.id === hayvanId);
  if (!h) { toast('Hayvan bulunamadı', true); return; }
  if (h.suttten_kesme_tarihi) { toast('Zaten sütten kesilmiş', true); return; }
  const yas = h.dogum_tarihi ? Math.floor((Date.now() - new Date(h.dogum_tarihi)) / 86400000) : null;
  const min = +(getState('protokol_ayar')?.find(x => x.anahtar === 'sutten_kesme_erken_uyari')?.deger ?? 40);
  if (yas !== null && yas < min && !confirm(`Buzağı ${yas} günlük (min ${min}). Çok erken — yine de kesilsin mi?`)) return;
  if (!confirm(`${getDisplayKupe(h)} sütten kesilecek. Onaylıyor musunuz?`)) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    await rpc('buzagi_sutten_kesme_onayla', { p_hayvan_id: hayvanId });
    toast(`✅ ${getDisplayKupe(h)} sütten kesildi`);
    // kart-tazeleme T3 (R3): closeDet KALDIRILDI — kayıt sonrası kart KAPANMAZ;
    // pullTables sonu kancası (_detAciksaTazele) kartı yerinde tazeler.
    pullTables(['hayvanlar','gorev_log','protokol_instance']).then(renderSafe).catch(console.warn);
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '🍼 Sütten Kes'; } }
}
/**
 * İnternet bağlantısı kontrolü yapılarak, belirtilen hayvan için en yeni sütten kesme işlem kaydı bulunur ve bu kaydı geri alır.
 * Eğer işlem kaydı bulunamazsa, hayvan kaydı üzerinde 'Sütten Kesme' etiketli bir akış işlemi başlatır.
 * @param {string} hayvanId Geri alınacak sütten kesme işlemiyle ilgili hayvanın benzersiz kimliği.
 * @param {HTMLElement} btn İşlem tamamlandıktan sonra aktif hale getirilecek buton elemanı.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
async function suttenKesGeriAl(hayvanId, btn) {
  // L4-W2: tek motor — sütten kesme L2'ye bağlandı (hedef: SUTTEN_KESME tx'i;
  // çözülemeyen kayıtta hayvanlar satır hedefi — sunucu yönlendirmesi çalışır).
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const h = (getState('animals') || []).find(a => a.id === hayvanId);
  const kim = h ? getDisplayKupe(h) : '';
  try {
    const liste = await idbGetAll('islem_log');
    // EN YENİ SUTTEN_KESME kaydı (L4-W2 review-3: first-match sıra bağımlılığı)
    const adaylar = liste.filter(l => l.tip === 'SUTTEN_KESME' && (l.ref_id === hayvanId || l.ana_hayvan_id === hayvanId) && (!l.durum || l.durum !== 'geri_alindi'));
    const islem = adaylar.sort((a, b) => String(b.created_at || b.tarih || '').localeCompare(String(a.created_at || a.tarih || '')))[0];
    if (islem) { await dgGeriAlFromEntry(islem); return; }
    await dgGeriAlAkisi({ tablo: 'hayvanlar', pk: hayvanId }, 'satir', { olayEtiketi: 'Sütten Kesme', zaman: (h && h.suttten_kesme_tarihi) || '', kim });
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '↩️ Sütten Kesmeyi Geri Al'; } }
}
window.openSuttenKesModal = openSuttenKesModal;
window.renderBuzagiPicker = renderBuzagiPicker;
window.suttenKesmeEsigi = suttenKesmeEsigi;
window.skHepsiniSec = skHepsiniSec;
window.skOnayla = skOnayla;
window.suttenKesTekil = suttenKesTekil;
window.suttenKesGeriAl = suttenKesGeriAl;

// ── PROTOKOL AYARLARI (Ayarlar paneli) ───────
/**
 * Protokol ayarlarını yükler, ilgili form alanlarını mevcut değerlerle doldurur ve 'sutten_kesme_gun' seçeneği için butonları oluşturur.
 * @returns {void}
 */
function protokolAyarYukle() {
  const rows = getState('protokol_ayar') || [];
  /**
   * Verilen anahtar (k) değerine sahip satırı bulup, o satırdaki 'deger' alanını döndürür.
   * @param {any} k Aranan anahtar değeri.
   * @returns {any} Anahtara eşleşen satırdaki 'deger' değeri yoksa undefined.
   */
  const val = k => rows.find(r => r.anahtar === k)?.deger;
  document.querySelectorAll('#m-ayarlar [data-ayar]').forEach(inp => {
    const v = val(inp.dataset.ayar); if (v != null) inp.value = v;
    inp.onchange = () => protokolAyarKaydet(inp.dataset.ayar, inp.value);
  });
  const wrap = document.getElementById('pa-chips-sutten_kesme_gun');
  if (wrap) {
    const cur = val('sutten_kesme_gun');
    wrap.innerHTML = [45,60,75,90,105,120].map(g =>
      `<button class="btn ${+cur===g?'':'btn-g'}" data-action="pa-chip" data-anahtar="sutten_kesme_gun" data-deger="${g}" style="font-size:.72rem;padding:3px 8px">${g}</button>`).join('');
  }
}
/**
 * Verilen protokol ayarı anahtarını ve değerini günceller, arayüzü yeniler ve hata durumunda kullanıcıya bildirim gösterir.
 * @param {string} anahtar Güncellenecek protokol ayarının anahtarı.
 * @param {number|string} deger Güncellenecek protokol ayarının değeri.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda void döner.
 * @rpc protokol_ayar_guncelle
 * @tablo protokol_ayar (okuma), protokol_ayar (tazeleme)
 */
async function protokolAyarKaydet(anahtar, deger) {
  try {
    await rpc('protokol_ayar_guncelle', { p_anahtar: anahtar, p_deger: +deger });
    toast(`✅ ${anahtar} = ${deger}`);
    await pullTables(['protokol_ayar']);
    if (typeof setState === 'function') { try { setState('protokol_ayar', await getData('protokol_ayar')); } catch(e){} }
    protokolAyarYukle();
  } catch (e) { toast(getUserMessage(e), true); }
}
window.protokolAyarYukle = protokolAyarYukle;
window.protokolAyarKaydet = protokolAyarKaydet;

// ── TOHUMLANABILIR ONAY ──────────────────────
/**
 * İnternet bağlantısı kontrolü yapılarak belirtilen hayvanın tohumlanabilir olarak onaylanmasını sağlar.
 * Onay başarılı olduğunda ilgili tabloyu günceller ve butonu eski haline getirir.
 * @param {number|string} hayvanId Onaylanacak hayvanın benzersiz kimlik numarası.
 * @param {HTMLElement} btn Tıklanma olayını tetikleyen buton elemanı (opsiyonel).
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen bir Promise.
 * @rpc hayvan_tohumlanabilir_onayla
 * @tablo hayvanlar (tazeleme)
 */
async function submitTohumOnayla(hayvanId, btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const h = getState('animals').find(a => a.id === hayvanId);
  if (!h) { toast('Hayvan bulunamadı', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    await rpc('hayvan_tohumlanabilir_onayla', { p_hayvan_id: hayvanId });
    toast(`✅ ${getDisplayKupe(h)} tohumlanabilir olarak onaylandı`);
    closeDet();
    pullTables(['hayvanlar']).then(renderSafe).catch(console.warn);
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '✅ Tohumlanabilir Onayla'; } }
}
async function submitTohumErtele(hayvanId, ay, btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const h = getState('animals').find(a => a.id === hayvanId);
  if (!h) { toast('Hayvan bulunamadı', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const res = await rpc('hayvan_tohumlama_ertele', { p_hayvan_id: hayvanId, p_ay: ay });
    toast(`✅ ${getDisplayKupe(h)} tohumlama ${ay} ay ertelendi${res?.hedef_tarih ? ' (hedef: ' + res.hedef_tarih + ')' : ''}`);
    closeM('m-tohum-ertele');
    closeDet();
    pullTables(['hayvanlar']).then(renderSafe).catch(console.warn);
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '⏰ Ertele'; } }
}
/**
 * Belirtilen hayvan ID'si ve kupe bilgisi ile tohumlama erteleme formunu açar.
 * @param {string} hayvanId - Tohumlama yapılacak hayvanın ID'si.
 * @param {string} kupe - Tohumlama yapılacak kupe bilgisi.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function openTohumErtele(hayvanId, kupe) {
  g('te-hid').value = hayvanId;
  g('te-title').textContent = `⏰ Tohumlama Ertele — ${kupe}`;
  g('te-ay').value = '1';
  openM('m-tohum-ertele');
}

// ── ORTAK AŞI PICKER (checkbox + arama) ────────────
// m-vaccine (prefix 'v') ve m-bulk-vaccine (prefix 'bv') paylaşır
/**
 * Verilen konteyner ID'sindeki aşı listesini oluşturur. Aşıları 'Zorunlu Aşılar' ve 'Diğer Aşılar' gruplarına ayırarak HTML olarak render eder.
 * @param {string} containerId Render edilecek HTML elemanının ID'si.
 * @param {string} prefix Oluşturulan HTML elemanlarında ve event handler'larında kullanılacak ön ek.
 * @returns {void}
 * @tablo vaccines (okuma)
 */
async function renderVaccinePicker(containerId, prefix){
  const vaccines = (await getData('vaccines')) || [];
  const c = document.getElementById(containerId);
  if(!c) return;
  const groups = { 'Zorunlu Aşılar':[], 'Diğer Aşılar':[] };
  vaccines.forEach(vx => (vx.is_mandatory?groups['Zorunlu Aşılar']:groups['Diğer Aşılar']).push(vx));
  const groupHtml = Object.keys(groups).filter(g=>groups[g].length).map(g=>{
    const items = groups[g].map(vx=>{
      const esc=(vx.name||'').replace(/"/g,'&quot;');
      const dt=(vx.disease_target||'').replace(/"/g,'&quot;');
      return '<label class="vp-item" data-name="'+esc.toLowerCase()+' '+dt.toLowerCase()+'" '+
        'style="display:flex;align-items:center;gap:8px;padding:5px 2px;cursor:pointer">'+
        '<input type="checkbox" class="'+prefix+'-chk" data-id="'+vx.id+'" data-name="'+esc+'" '+
        'data-dose="'+(vx.dose||'')+'" data-unit="'+(vx.unit||'ml')+'" data-rid="'+(vx.repeat_interval_days||'')+'" '+
        'onchange="'+prefix+'ChkChange(this)" style="width:18px;height:18px;accent-color:var(--green);flex-shrink:0;cursor:pointer">'+
        '<div style="flex:1;min-width:0"><div style="font-size:.82rem;font-weight:600;color:var(--ink)">'+vx.name+'</div>'+
        (dt?'<div style="font-size:.65rem;color:var(--ink3)">'+vx.disease_target+'</div>':'')+'</div></label>';
    }).join('');
    return '<div style="margin-bottom:8px"><div style="font-size:.65rem;font-weight:800;color:var(--ink3);text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px;padding:3px 0;border-bottom:1px solid var(--card3)">'+g+'</div>'+items+'</div>';
  }).join('');
  c.innerHTML =
    '<input class="fi" placeholder="Aşı ara…" oninput="vaccinePickerSearch(\''+prefix+'\',this.value)" style="margin-bottom:6px">'+
    '<div id="'+prefix+'-list" style="max-height:200px;overflow-y:auto;background:var(--card);border-radius:8px;padding:8px;border:1px solid var(--card3)">'+
    (groupHtml||'<div style="color:var(--ink3);font-size:.78rem;padding:8px">Aşı yok</div>')+'</div>'+
    '<div id="'+prefix+'-rows" style="margin-top:8px"></div>';
}

/**
 * Belirli bir önekli liste elemanlarını, verilen arama terimine göre filtreleyip gösterir veya gizler.
 * @param {string} prefix Arama yapılacak listeyi belirten önek (örneğin 'vaccine-picker').
 * @param {string} term Arama yapılacak terim. Boş ise tüm öğeler gösterilir.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
function vaccinePickerSearch(prefix, term){
  const t=(term||'').toLowerCase().trim();
  document.querySelectorAll('#'+prefix+'-list .vp-item').forEach(el=>{
    el.style.display = (!t || (el.dataset.name||'').includes(t)) ? 'flex' : 'none';
  });
}

// Seçili aşı satırlarını topla: [{id,name,dose,stdDose,offset,defOffset}]
/**
 * Belirli bir önek (prefix) ile başlayan ve seçili olan aşı satırlarını toplar.
 * Seçili kontrollerin ID'si, adı, doz miktarı, standart doz ve offset değerlerini içeren bir dizi döndürür.
 * @param {string} prefix Seçili kontrollerin ve ilgili inputların ID'lerinde kullanılabilecek önek (örneğin "vaccine").
 * @returns {Array} Seçili aşı kayıtlarının (id, name, dose, stdDose, offset, defOffset) içeren nesnelerden oluşan dizi.
 */
function selectedVaccineRows(prefix){
  const out=[];
  document.querySelectorAll('.'+prefix+'-chk:checked').forEach(chk=>{
    const id=chk.dataset.id;
    const doseInp=document.querySelector('#'+prefix+'-row-'+id+' .vp-dose');
    const offInp =document.querySelector('#'+prefix+'-row-'+id+' .vp-off');
    out.push({
      id, name:chk.dataset.name,
      dose: doseInp && doseInp.value!=='' ? parseFloat(doseInp.value) : null,
      stdDose: chk.dataset.dose!=='' ? parseFloat(chk.dataset.dose) : null,
      offset: offInp && offInp.value!=='' ? parseInt(offInp.value,10) : null,
      defOffset: offInp && offInp.dataset.def!=='' ? parseInt(offInp.dataset.def,10) : null
    });
  });
  return out;
}

// ── AŞI MODAL (çoklu picker) ─────────────────
/**
 * İlgili tablolardan cache güncellemesi yapılarak aşı seçiciyi render eder ve tarih alanına varsayılan değer atar; ayrıca hayvan ID'si değiştiğinde satır yenileme dinleyicisini bağlar.
 * @returns {Promise<void>} İşlemin tamamlanması.
 * @olay change
 * @tablo vaccination_log (tazeleme), vaccine_diseases (tazeleme), vaccine_protocol_steps (tazeleme)
 */
async function loadVaccinesDropdown() {
  // Ö4: naive hesabı için cache garanti (vaccination_log + vaccine_diseases + protocol_steps)
  await pullTables(['vaccination_log','vaccine_diseases','vaccine_protocol_steps']).catch(()=>{});
  await renderVaccinePicker('v-vaccine-picker','v');
  const _d=document.getElementById('v-date');
  if(_d && !_d.value) _d.value=bugun();
  // Ö5: hayvan değişince seçili satır hint'lerini yenile
  const _vh=document.getElementById('v-hid');
  if(_vh && !_vh._refreshBound){ _vh.addEventListener('change', _vRefreshRows); _vh._refreshBound=true; }
}

// muadil naive: hayvanın bu aşıyı kapsayan hastalık geçmişi var mı?
/**
 * Belirli bir hayvanın ve aşı ID'si için aşı loglarını kontrol eder;
 * hayvanın bu aşıyı almış olması veya bu aşı ile korunan hastalıkların,
 * hayvanın daha önce aldığı başka aşılarla korunduğu hastalıklarla örtüşmesi durumunda false döner.
 * @param {string} animalId Kontrol edilecek hayvanın ID'si.
 * @param {string} vaccineId Kontrol edilecek aşı ID'si.
 * @returns {boolean} Hayvanın bu aşıya uygun olup olmadığına dair boolean değer.
 */
function _vaccineNaive(animalId, vaccineId){
  const logs=(getState('vaccination_log')||[]).filter(l=>l.animal_id===animalId);
  if(!logs.length) return true;
  const vd=getState('vaccine_diseases')||[];
  const myDis=new Set(vd.filter(x=>x.vaccine_id===vaccineId).map(x=>x.disease_id));
  for(const l of logs){
    if(l.vaccine_id===vaccineId) return false;
    const od=vd.filter(x=>x.vaccine_id===l.vaccine_id).map(x=>x.disease_id);
    if(od.some(d=>myDis.has(d))) return false;
  }
  return true;
}
/**
 * Belirtilen aşı ID'sine sahip ve adım numarası 2 olan protokol adımını bulup,
 * bu adımın 'offset_gun' değerini döndürür.
 * @param {number} vaccineId Aşı kimliği.
 * @returns {number|null} Bulunan adımın 'offset_gun' değeri veya bulunamazsa null.
 */
function _vStep2(vaccineId){
  const s=(getState('vaccine_protocol_steps')||[]).find(x=>x.vaccine_id===vaccineId && x.adim_no===2);
  return s? s.offset_gun : null;
}
/**
 * Verilen checkbox'ın durumu (checked/unchecked) değiştiğinde, ilgili satırı ekranda gösterir veya gizler.
 * Checkbox işaretliyse, hayvan bilgisi, doz ve offset hesaplama adımlarını gerçekleştiren yeni bir satır oluşturur.
 * Checkbox işaretlenmemişse, ilgili ID'li satırı DOM'dan kaldırır.
 * @param {Object} chk İşlem yapılacak checkbox elemanı.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function vChkChange(chk){
  const id=chk.dataset.id, rows=document.getElementById('v-rows');
  if(!rows) return;
  if(chk.checked){
    const hid=v('v-hid');
    const hayvan=hayvanByKupeRef(hid); // K7: küpe eşleşmesinde aktif önce
    const naive=hayvan? _vaccineNaive(hayvan.id,id):true;
    const step2=_vStep2(id);
    const rid=chk.dataset.rid!==''?parseInt(chk.dataset.rid,10):null;
    let defOff=null, hint='';
    if(naive && step2!=null){ defOff=step2; hint='2. doz: +'+step2+'g'; }
    else if(rid!=null){ defOff=rid; hint='yıllık: +'+rid+'g'; }
    else hint='tekrar yok';
    const row=document.createElement('div');
    row.id='v-row-'+id;
    row.style.cssText='background:rgba(78,154,42,.06);border:1px solid rgba(78,154,42,.2);border-radius:8px;padding:8px;margin-bottom:6px';
    row.innerHTML='<div style="font-size:.78rem;font-weight:700;color:var(--green);margin-bottom:5px">'+chk.dataset.name+'</div>'+
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">'+
      '<input type="number" step="0.1" class="fi vp-dose" placeholder="Doz" value="'+(chk.dataset.dose||'')+'" style="margin:0">'+
      '<input type="number" class="fi vp-off" placeholder="Offset (g)" '+(defOff!=null?'value="'+defOff+'"':'')+' data-def="'+(defOff!=null?defOff:'')+'" style="margin:0">'+
      '</div>'+
      '<div style="font-size:.65rem;color:var(--ink3);margin-top:4px">⏰ '+hint+'</div>';
    rows.appendChild(row);
  } else { document.getElementById('v-row-'+id)?.remove(); }
}
// Hayvan değişince seçili satırların naive hint'lerini yeniden hesapla
/**
 * Seçili olan tüm checkbox'ların (v-chk) ID'lerine sahip satırları DOM'dan kaldırır ve vChkChange fonksiyonunu tetikler.
 * @returns {void}
 */
function _vRefreshRows(){
  document.querySelectorAll('.v-chk:checked').forEach(chk=>{ document.getElementById('v-row-'+chk.dataset.id)?.remove(); vChkChange(chk); });
}

// ── AŞI UYGULA (tek hayvan, çoklu aşı) ───────
/**
 * İnternet bağlantısı ve form geçerliliği kontrollerinden sonra seçili hayvan ve aşıları kaydederek işlemi gerçekleştirir.
 * @param {HTMLElement} btn Kayıt butonu; işlem sırasında devre dışı bırakılır ve işlem tamamlandıktan sonra tekrar aktif edilir.
 * @returns {Promise<void>} İşlem tamamlandığında (başarılı veya başarısız) çağrılan fonksiyon.
 * @rpc add_vaccination
 * @tablo gorev_log (tazeleme), hayvanlar (tazeleme), stok_hareket (tazeleme), vaccination_log (tazeleme)
 */
async function submitVaccination(btn) {
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const hid = v('v-hid');
  const date = v('v-date');
  const notes = v('v-notes');
  const secili = selectedVaccineRows('v');
  if (!hid) { toast('⚠️ Hayvan seçin', true); return; }
  if (!secili.length) { toast('⚠️ En az bir aşı seçin', true); return; }
  if (!date) { toast('⚠️ Tarih girin', true); return; }
  if (date > bugun()) { toast('İleri tarih girilemez', true); return; }
  const hayvan = hayvanByKupeRef(hid); // K7: küpe eşleşmesinde aktif önce
  if (!hayvan) { toast(`⚠️ "${hid}" sürüde kayıtlı değil`, true); return; }

  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  let ok=0, fail=0, lastDue=null;
  try {
    for (const s of secili) {
      try {
        const res = await rpc('add_vaccination', {
          p_animal_id: hayvan.id, p_vaccine_id: s.id, p_date: date,
          p_dose_override: (s.dose!=null && s.dose!==s.stdDose) ? s.dose : null,
          p_notes: notes || null,
          p_next_offset_days: (s.offset!=null && s.offset!==s.defOffset) ? s.offset : null,
        });
        ok++; if (res && res.next_due) lastDue=res.next_due;
      } catch(e){ fail++; }
    }
    toast(`💉 ${ok} aşı kaydedildi${fail?` · ${fail} hata`:''}${(ok===1&&lastDue)?` · Sonraki: ${fmtTarih(lastDue)}`:''}`, fail>0);
    closeM('m-vaccine');
    resetVaccineForm();
    await pullTables(['vaccination_log', 'gorev_log', 'hayvanlar', 'stok_hareket']);
    renderSafe();
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '💉 Aşı Uygula'; }
  }
}

/**
 * Belirli form alanlarını (v-hid, v-date, v-notes) temizleyerek değerlerini boşaltır ve vaccine picker'ı 'v' değerine ayarlar.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function resetVaccineForm() {
  ['v-hid','v-date','v-notes'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  if (typeof renderVaccinePicker === 'function') renderVaccinePicker('v-vaccine-picker','v');
}

// ── GÖREV TAMAMLA ────────────────────────────
/**
 * Belirtilen görevi tamamlayarak arayüzü günceller, logları çeker ve hata durumunda uyarı gösterir.
 * @param {number|string} id Görev ID'si.
 * @param {number|string} hid Görev hedef ID'si.
 * @param {number|string} stokId Stok ID'si.
 * @param {number} miktar Miktar değeri.
 * @param {number|string} padok Padok ID'si.
 * @param {HTMLElement} btn Tıklanma durumunu (loading/hata) yönetmek için kullanılan buton elemanı.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata yakalandığında void döner.
 * @rpc gorev_tamamla
 * @tablo gorev_log (tazeleme), hayvanlar (tazeleme)
 */
async function doneTask(id, hid, stokId, miktar, padok, btn) {
  btn.disabled = true;
  btn.innerHTML = '<div class="spin" style="width:14px;height:14px;border-width:2px"></div>';
  try {
    await rpc('gorev_tamamla', { p_gorev_id: id, p_padok_hedef: padok || null });
    const el = document.getElementById('tc-' + id);
    if (el) { el.classList.add('done'); setTimeout(() => el.remove(), 320); }
    toast('✅ Tamamlandı');
    await pullTables(['gorev_log','hayvanlar']).catch(()=>{});
    if (typeof _islemSonrasiRefresh === 'function') _islemSonrasiRefresh();
    loadDash();
    // Sürü/padok listesini de tazele (grup/padok değiştiren görevler için — sütten kesme, padok değişim)
    if (typeof loadAnimals === 'function') loadAnimals().catch(()=>{});
  } catch (e) {
    btn.disabled = false;
    btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6L9 17l-5-5"/></svg>';
    toast(getUserMessage(e), true);
  }
}

// Görev detay modal
// openTaskDet, detayTamamla, detayIptal → ui.js'te tanımlı (daha tam versiyon)

// Manuel görev ekle
// ── Planlı aşı görevi: tür seçimi + checkbox'lı aşı planlayıcı ──
// Tedavi plan modalindeki gruplu checkbox dilinin aşıya uyarlanması: birden çok aşı
// seçilebilir; her seçim için doz satırı açılır (standart doz dolu gelir).
let _taVaxCache = [];
/**
 * 'ASI_PLANLI' değeri verilirse aşı alanını gösterir, yoksa gizler.
 * Aşı stok verilerini çeker, zorunlu ve diğer aşıları gruplar.
 * Her aşı için kalan stok miktarını hesaplar ve HTML listesi oluşturarak 'ta-vax-liste' elementine yazar.
 * @param {string} val - Aşı planlama durumu ('ASI_PLANLI' olmalı).
 * @returns {void} Fonksiyon bir değer döndürmez.
 * @tablo stok_hareket (okuma), stok (okuma), vaccines (okuma), vaccines (tazeleme)
 */
async function taskAddTipDegisti(val){
  const alani=document.getElementById('ta-asi-alani');
  if(!alani) return;
  if(val!=='ASI_PLANLI'){ alani.style.display='none'; return; }
  alani.style.display='block';
  const dozSatirlari=document.getElementById('ta-doz-satirlari'); if(dozSatirlari) dozSatirlari.innerHTML='';
  try{
    let vaccines=(await getData('vaccines'))||[];
    if(!vaccines.length){ await pullTables(['vaccines']).catch(()=>{}); vaccines=(await getData('vaccines'))||[]; }
    const [stockRows,hmvs]=await Promise.all([getData('stok'),getData('stok_hareket')]);
    const kalalar=_asiStokKalanlar(vaccines,stockRows,hmvs);
    _taVaxCache=vaccines;
    const liste=document.getElementById('ta-vax-liste');
    if(!liste) return;
    const zorunlu=vaccines.filter(v=>v.is_mandatory), diger=vaccines.filter(v=>!v.is_mandatory);
    const gruplar={}; if(zorunlu.length) gruplar['Zorunlu Aşılar']=zorunlu; if(diger.length) gruplar['Diğer Aşılar']=diger;
    let html='';
    for(const [g,liste2] of Object.entries(gruplar)){
      html+=`<div style="font-size:.62rem;font-weight:800;color:var(--ink3);text-transform:uppercase;letter-spacing:.06em;margin:4px 0 2px">${g}</div>`;
      for(const vx of liste2){
        const kalan=kalalar[vx.id];
        const kalanClr=kalan==null?'var(--ink3)':(kalan<=0?'var(--red2)':(kalan<=10?'var(--amber)':'var(--green)'));
        const kalanTxt=kalan==null?'stok yok':`kalan ${kalan} ${vx.unit||'ml'}`;
        html+=`<label style="display:flex;align-items:center;gap:8px;padding:5px 2px;cursor:pointer;border-bottom:1px solid var(--card2)">
          <input type="checkbox" class="ta-vaxchk" data-id="${escAttr(vx.id)}" onchange="taskAddVaxChkChange(this)" style="width:17px;height:17px;accent-color:var(--green);cursor:pointer;flex-shrink:0">
          <span style="flex:1;min-width:0"><span style="font-size:.8rem;font-weight:600;color:var(--ink)">${esc(vx.name||vx.id)}</span>
          ${vx.dose?`<span style="font-size:.65rem;color:var(--ink3);margin-left:4px">standart ${vx.dose} ${vx.unit||'ml'}</span>`:''}</span>
          <span style="font-size:.66rem;font-weight:700;color:${kalanClr};flex-shrink:0">${kalanTxt}</span></label>`;
      }
    }
    liste.innerHTML=html||'<div style="color:var(--ink3);font-size:.78rem;padding:8px">Aşı yok</div>';
  }catch(e){ toast('Aşı listesi yüklenemedi', true); }
}
// Checkbox işaretlenince doz satırı aç/kapat (standart doz dolu gelir)
/**
 * Vaksinin kontrol kutucuğunun durumu değiştiğinde, kutucu işaretliyse ilgili doz giriş satırını ekleme, işaretli değilse satırı kaldırma işlemini yapar.
 * @param {HTMLElement} chk Kontrol durumu (checked/unchecked) izlenen HTML element (genellikle bir checkbox).
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function taskAddVaxChkChange(chk){
  const satirlari=document.getElementById('ta-doz-satirlari'); if(!satirlari) return;
  const vax=_taVaxCache.find(v=>v.id===chk.dataset.id);
  const stdDoz=vax?.dose??'';
  const unit=vax?.unit||'ml';
  if(chk.checked){
    const row=document.createElement('div');
    row.id='ta-dozrow-'+chk.dataset.id;
    row.style.cssText='display:flex;align-items:center;gap:6px;background:rgba(78,154,42,.06);border:1px solid rgba(78,154,42,.2);border-radius:8px;padding:6px 8px;margin-bottom:5px';
    row.innerHTML=`<span style="font-size:.72rem;font-weight:700;color:var(--green);min-width:70px">${esc(chk.dataset.name||'')}</span>
      <input type="number" step="0.5" min="0.5" class="fi ta-doz-giris" data-vax="${escAttr(chk.dataset.id)}" value="${escAttr(stdDoz)}" placeholder="doz" style="width:80px;margin:0;padding:5px 8px">
      <span style="font-size:.68rem;color:var(--ink3)">${unit}</span>`;
    satirlari.appendChild(row);
  } else {
    document.getElementById('ta-dozrow-'+chk.dataset.id)?.remove();
  }
}
// İşaretli aşıları topla → [{vaccine_id,doz,name,unit}] (doz girilmemişse standart)
/**
 * Seçili aşılar için doz bilgilerini toplar ve döndürür.
 * @returns {Array} Seçili aşıların ID'si, doz miktarı, adı ve birimi içeren nesnelerden oluşan dizi.
 */
function taskAddSeciliAsilar(){
  const out=[];
  document.querySelectorAll('.ta-vaxchk:checked').forEach(chk=>{
    const row=document.getElementById('ta-dozrow-'+chk.dataset.id);
    const inp=row?.querySelector('.ta-doz-giris');
    const vax=_taVaxCache.find(v=>v.id===chk.dataset.id);
    const doz=inp&&inp.value!==''?parseFloat(inp.value):(vax?.dose??null);
    out.push({ vaccine_id:chk.dataset.id, doz, name:vax?.name||chk.dataset.name, unit:vax?.unit||'ml' });
  });
  return out;
}
// Manuel görev formunu her açılışta sıfırla (bayat tip/doz/aşı taşınmaz)
/**
 * Manuel girişli formu sıfırlar, ilgili alanları temizler ve tip değişikliği olayını tetikler.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function taskAddFormSifirla(){
  const tt=document.getElementById('ta-tip'); if(tt) tt.value='MANUEL';
  ['ta-hid','ta-desc'].forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });
  document.querySelectorAll('.ta-vaxchk:checked').forEach(c=>{ c.checked=false; });
  const ds=document.getElementById('ta-doz-satirlari'); if(ds) ds.innerHTML='';
  taskAddTipDegisti('');
}
// Hayvanın 1 yıl içinde aynı hastalığı kapsayan aşısı var mı? (marka bağımsız; _vaccineNaive'in 1 yıllık hali)
/**
 * Son bir yıl içinde, belirtilen aşıyla aynı aşı ya da en az bir ortak hastalık kapsamına giren bir aşılama kaydı varsa uyarı bilgisi döndürür.
 * @param {string|number} hayvanId - Kontrol edilecek hayvanın kimliği.
 * @param {string|number} vaccineId - Karşılaştırma yapılacak aşının kimliği.
 * History is read from IDB: pullTables writes only IDB, never app state.
 * @returns {Promise<Object|null>} Tekrar uyarısı varsa {tarih, ad} şeklinde bilgi, yoksa null.
 */
async function _asiTekrarUyariBilgisi(hayvanId, vaccineId){
  const sinir=new Date(); sinir.setDate(sinir.getDate()-365);
  const isoSinir=sinir.toISOString().slice(0,10);
  const logs=await getData('vaccination_log', l=>l.animal_id===hayvanId&&l.vaccination_date&&l.vaccination_date>=isoSinir);
  if(!logs.length) return null;
  const vd=await getData('vaccine_diseases');
  const myDis=new Set(vd.filter(x=>x.vaccine_id===vaccineId).map(x=>x.disease_id));
  const vaxlar=await getData('vaccines');
  for(const l of logs.sort((a,b)=>(b.vaccination_date||'').localeCompare(a.vaccination_date||''))){
    const ad=(vaxlar.find(v=>v.id===l.vaccine_id)||{}).name||'aşı';
    if(l.vaccine_id===vaccineId) return { tarih:l.vaccination_date, ad };
    const od=vd.filter(x=>x.vaccine_id===l.vaccine_id).map(x=>x.disease_id);
    if(od.some(d=>myDis.has(d))) return { tarih:l.vaccination_date, ad };
  }
  return null;
}

/**
 * "Görev Ekle" formunu doğrulayıp görev kaydını oluşturur. Planlı aşı tipinde
 * seçili aşıları, dozları, küpe eşleşmesini ve mükerrer planları kontrol eder;
 * gerekirse stok rezerve eden RPC çağrısıyla tek/toplu aşı görevi planlar,
 * 1 yıllık tekrar uyarısı varsa kullanıcıya onay sorar. Diğer görev tiplerinde
 * doğrudan gorev_log kaydı yazar; sonunda görev listesini ve panoyu yeniler,
 * butonu geçici olarak devre dışı bırakıp eski haline döndürür.
 * @param {HTMLElement|null} btn - Tıklanan buton; işlem süresince devre dışı bırakılır, boş geçilebilir.
 * @returns {Promise<void>} Görev oluşturma işleminin tamamlanmasını bekleyen Promise; değer döndürmez.
 * @rpc asi_gorev_planla, asi_toplu_planla
 * @tablo gorev_log (okuma), stok_hareket (tazeleme), stok (tazeleme), vaccination_log (tazeleme), vaccine_diseases (tazeleme)
 */
async function submitTaskAdd(btn) {
  const desc  = v('ta-desc');
  const tarih = v('ta-tarih');
  const tip   = v('ta-tip');
  const planli = tip==='ASI_PLANLI';
  if (planli ? !tarih : (!desc || !tarih)) { toast(planli?'Tarih zorunlu':'Açıklama ve Tarih zorunlu', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Oluşturuluyor…'; }
  try {
    const hid    = v('ta-hid').trim();
    // B15: devlet_kupe de denenir; serbest metin hayvana bağlanamıyorsa görev
    // yaratılmaz — eskiden yazılan string gorev_log.hayvan_id'ye giriyor, gece
    // cron'u (gorev_orphan_temizle) görevi sessizce siliyordu
    const hayvan = hid ? hayvanByKupeRef(hid) : null; // K7: küpe eşleşmesinde aktif önce
    if (hid && !hayvan) { toast(`⚠️ "${hid}" sürüde kayıtlı değil — hayvan alanını boş bırakırsanız genel görev oluşur`, true); return; }
    if (planli) {
      // Planlı aşı: checkbox'lı çoklu seçim → tek kart (+ alt görevler), stok plan anında rezerve.
      if (!navigator.onLine) { toast('⚠️ Planlı aşı için internet gerekli (stok rezervasyonu)', true); return; }
      const items = taskAddSeciliAsilar();
      if (!items.length) { toast('En az bir aşı seçin', true); return; }
      if (items.some(it => !it.doz || it.doz <= 0)) { toast('Seçili tüm aşılar için geçerli doz girin (ml)', true); return; }
      if (!hayvan) { toast('Planlı aşı görevi için küpe zorunlu', true); return; }
      // Mükerrer plan: aynı hayvan + aynı aşı + aynı gün için açık görev varsa engel
      const acikPlanlilar = (await getData('gorev_log', g => g.gorev_tipi==='ASI_PLANLI' && !g.tamamlandi && !g.iptal && g.hedef_tarih===tarih)) || [];
      const cakisan = [];
      for (const it of items) {
        const v = _taVaxCache.find(vv => vv.id === it.vaccine_id);
        if (v?.stock_item_id && acikPlanlilar.some(g => g.stok_id === v.stock_item_id && g.hayvan_id === hayvan.id)) cakisan.push(v.name);
      }
      if (cakisan.length) { toast('⚠️ Bu tarih için zaten planlı: ' + cakisan.join(', '), true); return; }
      // Tekrar uyarısı: 1 yıl içinde aynı hastalığı kapsayan aşı (marka bağımsız) — engel değil
      // A failed load must not look like "no earlier vaccine": only a fully successful pull counts as checked.
      const gecmisTablolari = ['vaccination_log','vaccine_diseases'];
      const cekim = await pullTables(gecmisTablolari).catch(()=>null);
      let gecmisOkundu = gecmisTablolari.every(t => cekim?.ok?.includes(t));
      let uyariSatirlari = [];
      try {
        uyariSatirlari = (await Promise.all(items.map(async it => {
          const u = await _asiTekrarUyariBilgisi(hayvan.id, it.vaccine_id);
          return u ? `• ${it.name}: bu hayvan ${fmtTarih(u.tarih)} tarihinde "${u.ad}" olmuş` : null;
        }))).filter(Boolean);
      } catch (e) {
        console.warn('vaccine history read failed:', e);
        gecmisOkundu = false;
      }
      const tekrarVar = uyariSatirlari.length > 0;
      if (!gecmisOkundu) uyariSatirlari.push('⚠️ Aşı geçmişi kontrol edilemedi: bu hayvana aynı aşı daha önce yapılmış olabilir.');
      /**
       * Aşı görevi oluşturma işlemini gerçekleştirir. Tek bir aşı için 'asi_gorev_planla' veya birden fazla aşı için 'asi_toplu_planla' RPC çağrısı yapar, stok hareketlerini günceller ve kullanıcıya bildirim gösterir.
       * @returns {Promise<void>} İşlem tamamlandığında veya hata durumunda çağrılan Promise.
       * @rpc asi_gorev_planla, asi_toplu_planla
       * @tablo stok_hareket (tazeleme), stok (tazeleme)
       */
      const olustur = async () => {
        let res;
        if (items.length === 1) {
          res = await rpc('asi_gorev_planla', { p_hayvan_id: hayvan.id, p_vaccine_id: items[0].vaccine_id, p_doz: items[0].doz, p_tarih: tarih, p_aciklama: desc || null });
        } else {
          res = await rpc('asi_toplu_planla', { p_hayvan_id: hayvan.id, p_tarih: tarih, p_items: items.map(it => ({ vaccine_id: it.vaccine_id, doz: it.doz })), p_aciklama: desc || null }); // jsonb param → dizi (string scalar OLMAZ)
        }
        if (!res || res.ok === false) { toast(getUserMessage(res?.mesaj || 'Hata'), true); return; }
        await pullTables(['stok','stok_hareket']).catch(()=>{});
        toast(items.length > 1 ? `✅ Toplu aşı görevi (${items.length} aşı) — stok rezerve edildi` : '✅ Planlı aşı görevi oluşturuldu — stok rezerve edildi');
        closeM('m-task-add');
        taskAddFormSifirla();
        await loadTasks(_curTaskFilter || 'today');
        loadDash();
      };
      if (uyariSatirlari.length) {
        openConfirm(tekrarVar ? '⚠️ Tekrar aşı uyarısı' : '⚠️ Aşı geçmişi kontrol edilemedi', uyariSatirlari.join('\n') + '\n\nYine de kaydetmek istiyor musunuz?',
          () => olustur().catch(e => toast(getUserMessage(e), true)));
        return;
      }
      await olustur();
      return;
    } else {
      await write('gorev_log', {
        id: crypto.randomUUID(), hayvan_id: hayvan?.id || null,
        gorev_tipi: tip, aciklama: desc, hedef_tarih: tarih,
        tamamlandi: false, kaynak: 'MANUEL'
      });
      toast('✅ Görev oluşturuldu');
      closeM('m-task-add');
      taskAddFormSifirla();
      await loadTasks(_curTaskFilter || 'today');
      loadDash();
    }
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Görev Oluştur'; } }
}

/**
 * Görev düzenleme formundaki değişiklikleri doğrular ve onay penceresi açarak kaydetme işlemini başlatır.
 * @param {HTMLElement} btn - Düzenlemeyi tetikleyen düğme; onay sonrası kaydetme fonksiyonuna iletilir.
 * @returns {Promise<void>} Doğrulama başarısızsa veya değişiklik yoksa kaydetme başlatılmadan sonlanır.
 */
async function submitTaskEdit(btn) {
  if(!_curTaskDet) return;
  const desc  = v('te-desc');
  const tarih = v('te-tarih');
  if (!desc || !tarih) { toast('Açıklama ve Tarih zorunlu', true); return; }
  const t=_curTaskDet;
  const tip=v('te-tip');
  // Planlı aşı görevinin türü değiştirilemez — aktif stok rezervasyonu boşa düşer.
  if(t.gorev_tipi==='ASI_PLANLI' && tip!=='ASI_PLANLI'){
    toast('⚠️ Planlı aşı görevinin türü değiştirilemez — iptal edip yeniden oluşturun (stok iade edilir)', true); return;
  }
  const degisen={};
  if(t.aciklama!==desc) degisen.aciklama=desc;
  if(t.hedef_tarih!==tarih) degisen.hedef_tarih=tarih;
  if(t.gorev_tipi!==tip) degisen.gorev_tipi=tip;
  if(Object.keys(degisen).length===0){
    toast('Hiçbir değişiklik yapılmadı'); return;
  }
  // Diff mesajı oluştur
  const tipEtiket={MANUEL:'📋 Genel',TEDAVI:'🚑 Tedavi',ILAC_UYGULAMA:'💊 İlaç',PADOK_DEGISIM:'🐄 Padok',MUAYENE:'🩺 Muayene',ASI_PLANLI:'💉 Aşı (Planlı)',ILERI_GEBE_ASI:'💉 Aşı (İleri Gebe)',ILERI_GEBE:'💊 Takviye',SUTTEN_KESME:'🍼 Sütten',DIGER:'📂 Diğer'};
  const diffSatirlari=[];
  if('aciklama' in degisen) diffSatirlari.push('📝 Açıklama: "'+(t.aciklama||'')+'" → "'+desc+'"');
  if('hedef_tarih' in degisen) diffSatirlari.push('📅 Tarih: '+(t.hedef_tarih||'')+' → '+tarih);
  if('gorev_tipi' in degisen) diffSatirlari.push('🏷 Tür: '+(tipEtiket[t.gorev_tipi]||t.gorev_tipi)+' → '+(tipEtiket[tip]||tip));
  openConfirm('✏️ Görevi Düzenle', diffSatirlari.join('\n'), async() => kaydetTaskEdit(btn, t, degisen));
}

/**
 * Görev düzenleme formundaki değişiklikleri sunucuya göndererek görevi günceller,
 * başarılı olursa bildirimi gösterir, modalı kapatır, görev listesini ve dashboard'u yeniler,
 * ardından görev detayını açar. Hata durumunda kullanıcıya hata mesajı gösterir.
 * @param {HTMLElement} btn Kayıt butonu elemanı.
 * @param {Object} t Güncellenecek görev nesnesi.
 * @param {Object} degisen Güncellenen görev alanları içeren nesne.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen Promise.
 * @rpc gorev_guncelle
 */
async function kaydetTaskEdit(btn, t, degisen) {
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    await rpc('gorev_guncelle', {
      p_id: t.id,
      p_aciklama: degisen.aciklama ?? null,
      p_hedef_tarih: degisen.hedef_tarih ?? null,
      p_gorev_tipi: degisen.gorev_tipi ?? null
    });
    toast('✅ Görev güncellendi');
    closeM('m-task-edit');
    await loadTasks(_curTaskFilter||'today');
    loadDash();
    _curTaskDet={...t,...degisen};
    openTaskDet(t.id);
  } catch(e){ toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '💾 Kaydet'; } }
}

// ── HASTALIK KAPAT ───────────────────────────
/**
 * Mevcut hastalık kaydını kapatır, kullanıcıya başarı mesajı gösterir ve ilgili tabloyu yeniler.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda undefined döndürür.
 * @rpc hastalik_kapat
 * @tablo cases (tazeleme)
 */
async function hstKapat() {
  if (!_curHst) return;
  try {
    const res = await rpc('hastalik_kapat', { p_id: _curHst.id });
    toast('✅ Hastalık kaydı kapatıldı');
    closeM('m-hst-det');
    await pullTables(['cases']); renderSafe();
  } catch(e) { toast('❌ ' + getUserMessage(e), true); }
}

// _editMode: true iken submitDisease → hastalik_guncelle çağırır
let _editMode = false;

/**
 * Hastalık/tedavi düzenleme formunu ve modalını sıfırlayıp kapatır: düzenleme modunu kapatır, form alanlarını temizler, ilaç satırları, tanı seçenekleri ve semptom çiplerini boşaltır, seçili semptom ve ilaç önbelleğini sıfırlar.
 * @returns {void}
 */
function closeDisease() {
  _editMode = false;
  globalThis._kizginlikTedaviId = null;
  const t = document.getElementById('m-disease-title');
  if (t) t.textContent = '🏥 Hastalık / Tedavi';
  ['d-hid','d-tani','d-sempt','d-lokasyon'].forEach(id => { const e = document.getElementById(id); if(e) e.value=''; });
  const kat = document.getElementById('d-kat'); if(kat) kat.value='';
  const sid = document.getElementById('d-sid'); if(sid) sid.value='';
  const gun = document.getElementById('d-tedavi-gun'); if(gun) gun.value='0';
  const dHid = document.getElementById('d-hid'); if(dHid){ dHid.readOnly=false; dHid.style.opacity=''; }
  if(g('ilac-rows')) g('ilac-rows').innerHTML='';
  if(g('tani-secenekler')) g('tani-secenekler').innerHTML='';
  if(g('sempt-chips')) g('sempt-chips').innerHTML='';
  if(g('d-lokasyon-wrap')) g('d-lokasyon-wrap').style.display='none';
  const gunWrap = document.getElementById('d-tedavi-gun')?.closest('.fg');
  if(gunWrap) gunWrap.style.display='';
  globalThis._semptomSecili = [];
  _ilacCache = [];
  closeM('m-disease');
}

/**
 * Seçili hastalık kaydını düzenleme modunda açar; form alanlarını mevcut kayıt verileriyle doldurur, semptom çiplerini oluşturur, detay modalını kapatıp düzenleme modalını açar.
 * @returns {void} Hiçbir değer döndürmez; aktif hasta kaydı yoksa işlem yapılmadan çıkar.
 */
function hstDuzenleAc() {
  if (!_curHst) return;
  _editMode = true;
  const t = document.getElementById('m-disease-title');
  if (t) t.textContent = '✏️ Hastalık Düzenle';
  const dHid = document.getElementById('d-hid');
  if (dHid) {
    const hayvan = getState('animals').find(a => a.id === _curHst.hayvan_id);
    dHid.value = hayvan ? (hayvan.kupe_no || hayvan.devlet_kupe || '') : '';
    dHid.readOnly = true;
    dHid.style.opacity = '0.6';
  }
  const dKat = document.getElementById('d-kat');
  if (dKat) { dKat.value = _curHst.kategori || ''; filterHastalikList(); }
  const dSid = document.getElementById('d-sid');
  if (dSid) dSid.value = _curHst.siddet || '';
  const dTani = document.getElementById('d-tani');
  if (dTani) dTani.value = _curHst.tani || '';
  globalThis._semptomSecili = [];
  const semptChips = g('sempt-chips');
  if (semptChips) semptChips.innerHTML = '';
  if (g('d-sempt')) g('d-sempt').value = '';
  const mevSemptomlar = (_curHst.semptomlar || '').split(',').map(s => s.trim()).filter(Boolean);
  mevSemptomlar.forEach(val => {
    if (_semptomSecili.includes(val)) return;
    _semptomSecili.push(val);
    const chips = g('sempt-chips'); if (!chips) return;
    const chip = document.createElement('span');
    chip.style.cssText = 'display:inline-flex;align-items:center;gap:4px;padding:4px 10px;background:rgba(42,107,181,.12);border:1px solid rgba(42,107,181,.25);border-radius:20px;font-size:.72rem;font-weight:700;color:var(--blue);cursor:pointer';
    chip.innerHTML = `${esc(val)} <span style="font-size:.9rem;opacity:.7" data-val="${escAttr(val)}" onclick="semptomKaldir(this.dataset.val,this.parentElement)">✕</span>`;
    chips.appendChild(chip);
    if (g('d-sempt')) g('d-sempt').value = _semptomSecili.join(', ');
  });
  updateSemptomDropdown(_curHst.kategori || '');
  if (g('d-lokasyon')) g('d-lokasyon').value = _curHst.lokasyon || '';
  const dHekim = document.getElementById('d-hekim');
  if (dHekim && _curHst.hekim_id) dHekim.value = _curHst.hekim_id;
  const gunWrap = document.getElementById('d-tedavi-gun')?.closest('.fg');
  if (gunWrap) gunWrap.style.display = 'none';
  if(g('ilac-rows')) g('ilac-rows').innerHTML='';
  closeM('m-hst-det');
  openM('m-disease');
}


/**
 * Hastalık kaydı güncellemesini yapar, form verilerini toplar ve sunucuya gönderir.
 * Başarılı güncelleme durumunda bildirim gösterir, ilgili tabloyu yeniler ve arayüzü günceller.
 * Hata durumunda hata mesajını gösterir ve butonu tekrar aktif eder.
 * @param {HTMLElement} btn Güncelleme işlemi sırasında devre dışı bırakılan buton elemanı.
 * @returns {Promise<void>} Güncelleme işleminin tamamlanmasını bekleyen Promise.
 * @rpc hastalik_guncelle
 * @tablo cases (tazeleme)
 */
async function hstGuncelle(btn) {
  if (!_curHst) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const res = await rpc('hastalik_guncelle', {
      p_id:         _curHst.id,
      p_tani:       v('d-tani')     || null,
      p_kategori:   v('d-kat')      || null,
      p_siddet:     v('d-sid')      || null,
      p_semptomlar: v('d-sempt')    || null,
      p_lokasyon:   v('d-lokasyon') || null,
      p_hekim_id:   v('d-hekim')    || null,
    });
    toast('✅ Güncellendi');
    closeDisease();
    await pullTables(['cases']);
    await renderFromLocal();
  } catch(e) { toast('❌ ' + getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '🏥 Kaydet + Görevler'; } }
}

/**
 * Mevcut hastalık kaydını silmek için onay ister, silme işlemini gerçekleştirir ve ilgili tabloları günceller.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda undefined döndürür.
 * @rpc hastalik_sil
 * @tablo cases (tazeleme)
 */
async function hstSilOnay() {
  if (!_curHst) return;
  const onay = confirm(`"${_curHst.tani || 'Bu kayıt'}" silinecek. Emin misin?`);
  if (!onay) return;
  try {
    const res = await rpc('hastalik_sil', { p_id: _curHst.id });
    toast('🗑 Kayıt silindi');
    closeM('m-hst-det');
    await pullTables(['cases']); renderSafe();
  } catch(e) { toast('❌ ' + getUserMessage(e), true); }
}

// ── TOHUMLAMA SONUÇ ──────────────────────────
// openTohDet → ui.js'de tanımlı
/**
 * Seçili "toh-sonuc" radyo düğmesinin değerini alıp TOH sonucunu kaydeder; seçim yoksa uyarı gösterir.
 * @returns {Promise<void>} Sonucun kaydedilmesi tamamlandığında çözülen bir Promise.
 */
async function tohSonucKaydet() {
  const sel = document.querySelector('input[name="toh-sonuc"]:checked');
  if (!sel) { toast('Sonuç seçin'); return; }
  await tohSonuc(sel.value);
}
/**
 * Belirtilen tohumlama kaydının durumunu günceller (Gebe, Boş veya Bekliyor),
 * ilgili RPC çağrılarını yapar, başarı mesajı gösterir, tablo verilerini çeker
 * ve detay modalını kapatır; açık kart pullTables sonu kancasıyla yerinde tazelenir.
 * @param {string} sonuc Kaydın yeni durumu ('Gebe', 'Boş' veya 'Bekliyor').
 * @param {HTMLElement} btn Tıklanan buton elemanı.
 * @returns {Promise<void>} İşlem tamamlandığında undefined döndürür.
 * @rpc tohumlama_sonuc_bekliyor, tohumlama_sonuc_bos
 * @tablo hayvanlar (tazeleme), islem_log (tazeleme), tohumlama (tazeleme)
 */
async function tohSonuc(sonuc, btn) {
  if (!_curToh) return;
  if (_curToh.sonuc === 'Gebe' || _curToh.sonuc === 'Doğum Yaptı') {
    toast('⛔ Bu kayıt değiştirilemez — hayvan kartını kullanın', true); return;
  }

  try {
    let rpcName, successMsg;
    if (sonuc === 'Gebe') {
      rpcName = 'tohumlama_sonuc_gebe';
      successMsg = '✅ Gebe olarak işaretlendi';
    } else if (sonuc === 'Boş') {
      // P9/S-5 (§18.15): Boş sonrası DEVAM SEÇİCİ — confirm + doğrudan
      // tohumlama_sonuc_bos yolu KALKTI; sonuc + devam adımı tek işlemde (P2b
      // sarmal). Bayrak kapalıysa (#6, S-5) bugünkü davranış yaşar (fallback).
      const _h=(getState('animals')||[]).find(a=>a&&a.id===_curToh.hayvan_id);
      await _devamSeciciAc('bos', {
        tohumlama_id: _curToh.id,
        kupe_no: (_h && (_h.kupe_no || _h.devlet_kupe)) || '',
        grup: (_h && _h.grup) || '',
        tohumlama_tarihi: _curToh.tarih || '',
        sperma: _curToh.sperma || '',
      });
      if (typeof window !== 'undefined' && window.__devamSecici && window.__devamSecici.acik) {
        // Seçici akışı devraldı — sonuç modalı kapanır; yazma seçicide (tek RPC).
        closeM('m-toh-det');
        return;
      }
      if (!confirm('Bu tohumlama kaydı "Boş" olarak işaretlenecek. Emin misiniz?')) return;
      const res = await rpc('tohumlama_sonuc_bos', { p_tohumlama_id: _curToh.id });
      if (!res.ok) { toast(res.mesaj || 'Hata'); return; }
      successMsg = 'Boş olarak işaretlendi';
    } else {
      const res = await rpc('tohumlama_sonuc_bekliyor', { p_tohumlama_id: _curToh.id });
      if (!res.ok) { toast(res.mesaj || 'Hata'); return; }
      successMsg = 'Bekliyor\'a alındı';
    }

    if (rpcName) {
      const res = await rpc(rpcName, { p_tohumlama_id: _curToh.id });
      if (!res.ok) { toast(res.mesaj || 'Hata'); return; }
    }
    toast(successMsg);
    await pullTables(['tohumlama', 'hayvanlar', 'islem_log']);
    closeM('m-toh-det');
    // kart-tazeleme T3 (§4): doğrudan openDet KALDIRILDI — çifte çizim temizliği;
    // pull seti kart okuma evreni İÇİ, _detAciksaTazele kancası kartı yerinde tazeler.
    await renderFromLocal();
  } catch (e) {
    // rpc() iş kuralı mesajlarını (data.mesaj / RAISE) zaten Türkçe fırlatır —
    // generic "tekrar deneyin"e çevirme, spesifik mesajı göster.
    toast('❌ Sonuç kaydedilemedi: ' + (e?.message || getUserMessage(e)), true);
  }
}

// ── GERİ ALMA: L4-W2 ile legacy yolu SÖKÜLDÜ (openGeriAl + islemGeriAl + a+b
// matematik modalı) — tüm geri alma işlemleri TEK girişten geçer:
// dgGeriAlAkisi / dgGeriAlFromEntry (js/degisiklikler/degisiklikler.js). ──

// ── STOK ─────────────────────────────────────
/**
 * Manuel stok ekleme işlemi başlatır, geçerli bir miktar kontrolü yapar,
 * RPC çağrısı ile stoğu ekler, ilgili tabloları günceller ve arayüzü yeniler.
 * @param {HTMLElement} btn Tıklanma olayını tetikleyen buton elemanı.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen Promise.
 * @rpc stok_ekleme
 * @tablo stok_hareket (tazeleme), stok (tazeleme)
 */
async function submitStk(btn) {
  const mik = Number.parseFloat(g('se-mik').value);
  if (!mik || mik <= 0) { toast('Geçerli miktar girin', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Ekleniyor…'; }
  try {
    const curStk=getState('curStok');
    await rpc('stok_ekleme', { p_stok_id: curStk.id, p_miktar: mik, p_notlar: 'Manuel ekleme' });
    toast(`✅ ${curStk.urun_adi}: +${mik} ${curStk.birim || ''}`);
    closeM('m-stk');
    await pullTables(['stok','stok_hareket']);
    await loadStock();
    loadDash();
    const _sp = document.getElementById('stok-panel');
    if(_sp?.style.transform !== 'translateX(100%)') loadStokPanel();
  } catch (e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Stok Ekle'; } }
}

/**
 * Stok ekleme formundaki verileri alarak yeni bir stok kalemi oluşturur veya mevcut stok miktarını günceller.
 * İlaç kategorisi seçildiyse etken madde ve konsantrasyon gibi ek doğrulamalar yapar, yoksa standart stok kaydını oluşturur.
 * Başarılı kayıt sonrası formu temizler, ilgili tabloları yeniler ve paneli günceller.
 * @param {HTMLElement} btn Kayıt butonu; işlem sırasında devre dışı bırakılır ve işlem sonrası tekrar aktif edilir.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 * @rpc ilac_ekle, stok_ekle, stok_ekleme
 * @tablo drug_products (tazeleme), stok_kategorileri (tazeleme), stok (tazeleme)
 */
async function submitStokAdd(btn) {
  const kat  = g('sa-kat')?.value || 'Antibiyotik';
  if(navigator.onLine) await pullTables(['stok_kategorileri']);
  const allKats = (await idbGetAll('stok_kategorileri')) || [];
  const isIlac = allKats.some(k => k.tip === 'ilac' && k.ad === kat);
  const isSperma = kat === 'Sperma';
  // İsim alanı tipe göre değişiyor
  const urun = isIlac
    ? (g('sa-ad')?.value||'').trim()
    : (g('sa-ad-diger')?.value||'').trim();
  if (!urun) { toast('İsim zorunlu', true); return; }
  const bslg = Number.parseFloat(g('sa-mik')?.value||'0');
  const birim = g('sa-birim')?.value || 'adet';
  const esik  = Number.parseFloat(g('sa-esik')?.value||'0') || 0;
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    // Aynı isimde stok var mı? Varsa miktarı ekle
    const mevcutlar = await idbGetAll('stok');
    const mevcut = mevcutlar.find(s => s.urun_adi?.toLowerCase() === urun.toLowerCase() && s.kategori === kat);
    let stokId;
    if (mevcut) {
      // Miktarı güncelle (RPC — stok_hareket ile immutable)
      stokId = mevcut.id;
      await rpc('stok_ekleme', { p_stok_id: stokId, p_miktar: bslg, p_notlar: `Stok güncellendi: ${urun}` });
      toast(`✅ ${urun} stoku güncellendi (+${bslg} ${birim})`);
    } else if (isIlac) {
      // YENİ İLAÇ — katalog (etken madde) ZORUNLU. Stok oluşturmadan ÖNCE doğrula.
      // İlaç kataloglanmadan eklenemez (tasarım kuralı); stok+drug_product atomik yazılır.
      if (!navigator.onLine) { toast('İlaç eklemek için internet gerekli (katalog kaydı)', true); return; }
      const etkenId = g('sa-etken')?.value || null;
      if (!etkenId) { toast('Etken madde zorunlu — ilaç kataloglanmadan eklenemez', true); return; }
      // "100mg/ml" gibi tek alandan değer+birim ayrıştırılır — eskiden değerin
      // kendisi p_concentration_unit'a gidiyordu (B29: birim alanına çöp veri)
      const route = g('sa-route')?.value || 'IM';
      const konstRaw = g('sa-konst')?.value?.trim() || null;
      let konstVal = null, konstUnit = null;
      if (konstRaw) {
        const km = konstRaw.match(/^(\d+(?:[.,]\d+)?)\s*([a-zA-Zµμ][a-zA-Zµμ\/]*)?$/);
        if (km) { konstVal = parseFloat(km[1].replace(',', '.')); konstUnit = km[2] || null; }
      }
      const r = await rpc('ilac_ekle', {
        p_urun_adi:           urun,
        p_kategori:           kat,
        p_birim:              birim,
        p_baslangic_miktar:   bslg,
        p_esik:               esik,
        p_drug_class_id:      etkenId,
        p_concentration:      konstVal,
        p_concentration_unit: konstUnit,
        p_default_route:      route
      });
      stokId = r?.stok_id;
      _drugsCache = [];
      toast(`✅ ${urun} eklendi (kataloglu)`);
    } else {
      // Yeni kayıt — ilaç olmayan stok kalemi
      const r = await rpc('stok_ekle', { p_urun_adi: urun, p_kategori: kat, p_birim: birim, p_baslangic_miktar: bslg, p_esik: esik });
      stokId = r?.id;
      toast(`✅ ${urun} eklendi`);
    }
    closeM('m-stok-add');
    ['sa-ad','sa-ad-diger','sa-mik','sa-esik','sa-konst'].forEach(id=>{const e=g(id);if(e)e.value='';});
    await pullTables(['stok','drug_products']);
    _drugsCache = [];
    const _sp = document.getElementById('stok-panel');
    if(_sp?.style.transform !== 'translateX(100%)') await loadStokPanel();
  } catch (e) { console.error('[StokAdd]', e); toast('❌ Stok eklenemedi: ' + (e?.message || getUserMessage(e)), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '💾 Kaydet'; } }
}


// ── GEBELİK EKLE ─────────────────────────────
/**
 * Gebelik kaydetme formunu doğrular, gerekli kontrolleri yapar ve veriyi sunucuya kaydeder.
 * @param {HTMLElement} btn Kayıt butonu referansı; işlem sırasında devre dışı bırakılır ve işlem sonrası tekrar aktif edilir.
 * @returns {Promise<void>} Kayıt işlemi tamamlandığında veya hata oluştuğunda çözülen bir Promise.
 * @rpc gebelik_kaydet_manual
 * @tablo hayvanlar (tazeleme), tohumlama (tazeleme)
 */
async function submitGebelikEkle(btn) {
  const modal = document.getElementById('m-gebelik');
  const hayvanId = modal?._hayvanId;
  if (!hayvanId) { toast('Hayvan seçilmedi', true); return; }
  const tarih = g('geb-tarih')?.value;
  if (!tarih) { toast('Tarih zorunlu', true); return; }
  const bugunTr = bugun();
  if (tarih > bugunTr) { toast('İleri tarih girilemez', true); return; }
  const sperma = (g('geb-sperma')?.value||'').trim();
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    await rpc('gebelik_kaydet_manual', { p_hayvan_id: hayvanId, p_tarih: tarih, p_sperma: sperma || null });
    toast('✅ Gebelik kaydedildi');
    closeM('m-gebelik');
    await pullTables(['tohumlama','hayvanlar']);
    renderSafe();
  } catch(e) { toast(getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Kaydet'; } }
}

// ── BİLDİRİM ─────────────────────────────────
/**
 * Belirtilen bildirim ID'sini 'görüldü' durumuna günceller, bildirim listesini yeniler ve bildirim rozetini günceller.
 * @param {string} bildirimId Güncellenecek bildirim için benzersel kimlik.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata durumunda (toast ile bildirildiğinde) undefined döndürür.
 */
async function bildirimGoruldu(bildirimId) {
  try {
    await write('bildirim_log', { durum: 'goruldu' }, 'PATCH', `id=eq.${bildirimId}`);
    loadBildirimler(_curBildirimTab || 'bekliyor');
    updateBildirimBadge();
  } catch (e) { toast(getUserMessage(e), true); }
}

// bildirimKontrol: ui.js'teki M-26 düzeltmeli (dedup + tag + 3-saat-öncesi
// hatırlatma) sürüm kullanılır — buradaki eskisi (B11) yükleme sırası
// gereği kazanıp saatlik tekrarlayan bildirim spam'i üretiyordu. Silindi.

/**
 * Tarayıcı bildirim desteğini kontrol eder, iOS cihazlarda gerekli ön koşulları sağlar ve bildirim izni ister.
 * @returns {boolean} Bildirim izni başarıyla alındıysa true, aksi takdirde false döndürür.
 */
async function bildirimIzniAl() {
  if (!('Notification' in window)) { toast('Tarayıcınız bildirimleri desteklemiyor', true); return false; }
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  if (isIOS && !window.navigator.standalone) { toast('iOS: Önce Ana Ekrana Ekle yapın, sonra bildirimleri açın', true); return false; }
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') { toast('Bildirim izni reddedilmiş — tarayıcı ayarlarından açın', true); return false; }
  const result = await Notification.requestPermission();
  return result === 'granted';
}

/**
 * Bildirim izni ister; izin verilirse bildirimleri etkinleştirip kontrolü başlatır, verilmezse uyarı gösterir.
 * @returns {Promise<void>} İşlem tamamlandığında çözülen bir Promise.
 */
async function bildirimAc() {
  const izin = await bildirimIzniAl();
  if (izin) { toast('✅ Bildirimler açık!'); localStorage.setItem('bildirim_aktif', '1'); bildirimKontrol(); }
  else { toast('⚠️ Bildirim izni verilmedi', true); }
}

// ──────────────────────────────────────────
// T-07 — İLAÇ YÖNETİMİ (hastalık detay)
// ──────────────────────────────────────────

/**
 * İlaç formunun görünürlüğünü açıp kapatır; form gizliyken görünür yapılır ve form alanları ile ilaç önbelleği sıfırlanır.
 * @returns {void}
 */
function hstIlacFormToggle() {
  const f = document.getElementById('hd-ilac-form');
  if (!f) return;
  const visible = f.style.display !== 'none';
  f.style.display = visible ? 'none' : 'block';
  if (!visible) {
    document.getElementById('hdi-stok-ac').value = '';
    document.getElementById('hdi-stok-id').value = '';
    document.getElementById('hdi-birim').value = '';
    document.getElementById('hdi-miktar').value = '';
    document.getElementById('hdi-yol').value = '';
    document.getElementById('hdi-bekleme').value = '';
    document.getElementById('ac-hdi').style.display = 'none';
    globalThis._hdiIlacCache = [];
  }
}

async function hstIlacEkle(btn) {
  const stokId  = document.getElementById('hdi-stok-id').value.trim();
  const miktar  = Number.parseFloat(document.getElementById('hdi-miktar').value);
  const yol     = document.getElementById('hdi-yol').value;
  const bekleme = parseInt(document.getElementById('hdi-bekleme').value) || null;
  if (!stokId)       { toast('❌ İlaç seçin', true); return; }
  if (!miktar || miktar <= 0) { toast('❌ Miktar girin', true); return; }
  if (!_curHst?.id)  { toast('❌ Hastalık kaydı bulunamadı', true); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
  try {
    const res = await rpc('tedavi_ekle', {
      p_vaka_id:       _curHst.id,
      p_hayvan_id:     _curHst.hayvan_id,
      p_ilac_stok_id:  stokId,
      p_miktar:        miktar,
      p_uygulama_yolu: yol || null,
      p_bekleme_gun:   bekleme,
      p_hekim_id:      null,
    });
    toast('✅ İlaç kaydedildi');
    hstIlacFormToggle();
    await renderHstIlaclar(_curHst.id);
    pullTables(['tedavi','stok','stok_hareket']).then(renderSafe).catch(console.warn);
  } catch(e) { toast('❌ ' + getUserMessage(e), true); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '💾 İlaç Kaydet'; } }
}


/**
 * Kullanıcıdan onay aldıktan sonra RPC ile tedavi kaydını siler, arayüzü ve ilgili tabloları günceller.
 * @async
 * @param {number|string} tedaviId - Silinecek tedavi kaydının kimliği.
 * @returns {Promise<void>} İşlem tamamlandığında hiçbir değer döndürmez.
 * @rpc tedavi_sil
 * @tablo stok_hareket (tazeleme), stok (tazeleme), tedavi (tazeleme)
 */
async function hstIlacSil(tedaviId) {
  if (!confirm('Bu ilaç kaydı silinsin mi?')) return;
  try {
    const res = await rpc('tedavi_sil', { p_tedavi_id: tedaviId });
    toast('✅ İlaç silindi');
    await renderHstIlaclar(_curHst.id);
    pullTables(['tedavi','stok','stok_hareket']).then(renderSafe).catch(console.warn);
  } catch(e) { toast('❌ ' + getUserMessage(e), true); }
}

// ── İLAÇ–STOK BAĞLAMA ────────────────────────────────────────
/**
 * İlaç ile stok kalemi arasındaki bağlantıyı kaydeder veya kaldırır; başarılı olursa ilaç önbelleğini güncelleyerek 'drugs' tablosunu yeniden çeker.
 * @param {string|number} drugId - Bağlanacak ilacın kimliği.
 * @param {string|number} stockItemId - Bağlanacak stok kaleminin kimliği; boş string verilirse bağlantı kaldırılır (NULL kaydedilir).
 * @returns {Promise<void>} İşlem tamamlandığında çözülen promise; hata durumunda kullanıcıya hata mesajı gösterilir.
 * @rpc link_drug_to_stock
 * @tablo drugs (tazeleme)
 */
async function submitDrugStokLink(drugId, stockItemId) {
  // Boş string → NULL (bağlantı kaldır)
  const stockId = stockItemId || null;
  try {
    const res = await rpc('link_drug_to_stock', {
      p_drug_id:       drugId,
      p_stock_item_id: stockId,
    });
    toast(stockId ? '✅ Stok bağlantısı kaydedildi' : '✅ Bağlantı kaldırıldı');
    // drugs cache'ini güncelle (IDB + _drugsCache)
    _drugsCache = [];
    await pullTables(['drugs']);
  } catch(e) { toast('❌ ' + getUserMessage(e), true); }
}

// ── TOPLU AŞILAMA ─────────────────────────────────────────────
/**
 * Hayvan durumlarından padok bilgilerini çıkarır, tekrarları kaldırır, Türkçe alfabetik sıralama yapar ve dropdown listesine ekler.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
async function loadBulkVaccinePadoklar() {
  const animals = getState('animals');
  if (!animals || !animals.length) return;
  const padoklar = [...new Set(animals.map(a => a.padok).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'tr', {sensitivity:'base'}));
  const sel = document.getElementById('bv-padok');
  if (!sel) return;
  sel.innerHTML = '<option value="">— Padok Seç —</option>' +
    padoklar.map(p => `<option value="${p}">${p}</option>`).join('');
}

/**
 * Seçilen padoka ait hayvanları getirip toplu aşılama listesinde küpe numaralarıyla gösterir; seçilen hayvanların ID'lerini global değişkende saklar.
 * @returns {Promise<void>} Liste güncellemesi tamamlanır, değer döndürmez.
 */
async function loadBulkVaccineHayvanlar() {
  const padok = document.getElementById('bv-padok')?.value;
  if (!padok) { toast('Padok seçin'); return; }
  const animals = getState('animals').filter(a => a.padok === padok);
  const list = document.getElementById('bv-hayvan-list');
  const count = document.getElementById('bv-count');
  if (count) count.textContent = animals.length > 0 ? animals.length : '';
  if (list) {
    if (!animals.length) {
      list.style.display = 'none';
      list.innerHTML = '';
    } else {
      list.style.display = 'block';
      list.innerHTML = animals.map(a =>
        `<span style="font-size:.72rem;background:var(--card2);padding:2px 6px;border-radius:4px;margin:2px;display:inline-block">
          ${esc(a.kupe_no || a.devlet_kupe || a.id)}
        </span>`
      ).join('');
    }
  }
  // Store selected animal IDs for submit
  window._bvAnimalIds = animals.map(a => a.id);
}

/**
 * Toplu aşı kaydı formunu hazırlar: gerekli tabloları çeker, aşı seçiciyi render eder, tarih alanını boşsa bugünün tarihiyle doldurur ve eski sonuç içeriğini temizler.
 * @returns {Promise<void>} Hazırlık işlemleri tamamlandığında çözülen bir Promise.
 * @tablo vaccine_diseases (tazeleme), vaccine_protocol_steps (tazeleme)
 */
async function loadBulkVaccineVaccines() {
  // Ö4: muadil/protokol cache (bulk'ta naive hint yok ama tutarlilik icin)
  await pullTables(['vaccine_diseases','vaccine_protocol_steps']).catch(()=>{});
  await renderVaccinePicker('bv-vaccine-picker','bv');
  const dateEl = document.getElementById('bv-tarih');
  if (dateEl && !dateEl.value) dateEl.value = bugun();
  const r=document.getElementById('bv-result'); if(r) r.innerHTML=''; // Ö8: eski sonucu temizle
}

// Bulk'ta naive hint YOK (çok hayvan) — sadece doz satırı, .vp-off yok
/**
 * Seçili kontrol elemanına (checkbox) bağlı olarak, ID'si o elemanın dataset'inde tanımlı olan bir satırı (row) oluşturur veya mevcut olanı siler.
 * @param {HTMLElement} chk Tıklanan veya durumu değişen checkbox elemanı.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function bvChkChange(chk){
  const id=chk.dataset.id, rows=document.getElementById('bv-rows');
  if(!rows) return;
  if(chk.checked){
    const row=document.createElement('div');
    row.id='bv-row-'+id;
    row.style.cssText='background:rgba(78,154,42,.06);border:1px solid rgba(78,154,42,.2);border-radius:8px;padding:8px;margin-bottom:6px';
    row.innerHTML='<div style="font-size:.78rem;font-weight:700;color:var(--green);margin-bottom:5px">'+chk.dataset.name+'</div>'+
      '<input type="number" step="0.1" class="fi vp-dose" placeholder="Doz (boş=standart '+(chk.dataset.dose||'?')+')" value="'+(chk.dataset.dose||'')+'" style="margin:0">';
    rows.appendChild(row);
  } else { document.getElementById('bv-row-'+id)?.remove(); }
}

/**
 * Seçilen hayvanlar için toplu aşılama işlemini gerçekleştirir; her seçili aşı için RPC çağrısı yapar, sonuçları arayüzde gösterir ve ilgili tabloları yeniler.
 * @returns {Promise<void>} İşlem tamamlandığında hiçbir değer döndürmez.
 * @rpc bulk_vaccination
 * @tablo gorev_log (tazeleme), islem_log (tazeleme), stok_hareket (tazeleme), vaccination_log (tazeleme)
 */
async function submitBulkVaccination() {
  const animalIds = window._bvAnimalIds || [];
  if (!animalIds.length) { toast('Önce hayvanları getirin'); return; }
  const secili = selectedVaccineRows('bv');
  if (!secili.length) { toast('En az bir aşı seçin'); return; }
  const tarih = document.getElementById('bv-tarih')?.value;
  if (!tarih) { toast('Tarih girin'); return; }
  const notes = document.getElementById('bv-notes')?.value || null;

  const submitBtn = document.querySelector('[data-action="submit-bv"]');
  if (submitBtn) submitBtn.disabled = true;
  let totOk=0, totErr=0;
  try {
    for (const s of secili) {
      try {
        const r = await rpc('bulk_vaccination', {
          p_animal_ids: animalIds, p_vaccine_id: s.id, p_date: tarih,
          p_dose_ml: (s.dose!=null && s.dose!==s.stdDose) ? s.dose : null, p_notes: notes });
        totOk += (r.success||0); totErr += ((r.errors||[]).length);
      } catch(e){ totErr += animalIds.length; }
    }
    const div = document.getElementById('bv-result');
    if (div) div.innerHTML = `<div style="margin-top:8px;font-size:.8rem">✅ ${totOk} uygulama${totErr?` · ⚠️ ${totErr} hata`:''}</div>`;
    if (totOk>0) {
      toast(`✅ ${animalIds.length} hayvan × ${secili.length} aşı`);
      pullTables(['vaccination_log','gorev_log','stok_hareket','islem_log']).catch(()=>{});
    } else {
      toast(`⚠️ Hiçbir aşı uygulanamadı${totErr?` · ${totErr} hata`:''}`, true);
    }
  } catch(e) {
    toast('❌ ' + getUserMessage(e), true);
    const div = document.getElementById('bv-result');
    if (div) div.innerHTML = `<div style="margin-top:8px;font-size:.8rem;color:var(--red2)">❌ Hata: ${esc(e.message)}</div>`;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// ============================================================
// TOPLU İLAÇ — m-bulk-ilac modal
// ============================================================

/**
 * Hayvan kayıtlarındaki padokları tekrarsız ve Türkçe alfabetik sıralı olarak "bi-padok" seçim listesini doldurur.
 * @returns {Promise<void>} Padok listesi yoksa veya seçim öğesi bulunamazsa işlem yapılmadan sonlanır.
 */
async function loadBulkIlacPadoklar() {
  const animals = getState('animals');
  if (!animals || !animals.length) return;
  const padoklar = [...new Set(animals.map(a => a.padok).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'tr', {sensitivity:'base'}));
  const sel = document.getElementById('bi-padok');
  if (!sel) return;
  sel.innerHTML = '<option value="">— Padok Seç —</option>' +
    padoklar.map(p => `<option value="${p}">${p}</option>`).join('');
}

/**
 * Seçili padoka ait hayvanları filtreleyerek toplu ilaçlama listesinde görüntüler ve seçilen hayvan kimliklerini kaydeder.
 * @returns {Promise<void>} Herhangi bir değer döndürmez.
 */
async function loadBulkIlacHayvanlar() {
  const padok = document.getElementById('bi-padok')?.value;
  if (!padok) { toast('Padok seçin'); return; }
  const animals = getState('animals').filter(a => a.padok === padok);
  const list = document.getElementById('bi-hayvan-list');
  const count = document.getElementById('bi-count');
  if (count) count.textContent = animals.length > 0 ? animals.length : '';
  if (list) {
    if (!animals.length) {
      list.style.display = 'none';
      list.innerHTML = '';
    } else {
      list.style.display = 'block';
      list.innerHTML = animals.map(a =>
        `<span style="font-size:.72rem;background:var(--card2);padding:2px 6px;border-radius:4px;margin:2px;display:inline-block">
          ${esc(a.kupe_no || a.devlet_kupe || a.id)}
        </span>`
      ).join('');
    }
  }
  // Store selected animal IDs for submit
  window._biAnimalIds = animals.map(a => a.id);
}

/**
 * Belirli ilaç kategorilerindeki stokları filtreleyip, bunları 'bi-ilac-sel' seçici elemanına
 * opsiyonlar olarak yükler.
 * @returns {void}
 */
async function loadBulkIlacDropdown() {
  const DRUG_KATEGORI = ['İlaç','Antibiyotik','NSAID','Hormon','Vitamin','Antiparaziter','Diğer İlaç'];
  const stoklar = (getState('stock') || []).filter(s => DRUG_KATEGORI.includes(s.kategori));
  const sel = document.getElementById('bi-ilac-sel');
  if (!sel) return;
  sel.innerHTML = '<option value="">— İlaç seçin —</option>' +
    stoklar.map(s => `<option value="${s.id}">${esc(s.urun_adi)} (${s.guncel ?? 0} ${s.birim || 'adet'})</option>`).join('');
}

/**
 * Toplu ilaç uygulama formunu doğrulayıp seçili hayvanlara bulk_ilac RPC'si ile ilaç uygular; sonucu modal ve özet olarak gösterir, verileri yeniler. Çift tıklamaya karşı kilit içerir.
 * @returns {Promise<void>} Hiçbir değer döndürmez.
 * @rpc bulk_ilac
 * @tablo islem_log (tazeleme), stok_hareket (tazeleme), stok (tazeleme)
 */
async function submitBulkIlac() {
  const animalIds = window._biAnimalIds || [];
  if (!animalIds.length) { toast('Önce padok seçip hayvanları getirin'); return; }
  const ilacId = document.getElementById('bi-ilac-sel')?.value;
  if (!ilacId) { toast('İlaç seçin'); return; }
  const miktar = parseFloat(document.getElementById('bi-miktar')?.value);
  if (!miktar || isNaN(miktar)) { toast('Miktar girin'); return; }
  if (miktar <= 0) { toast('Miktar sıfırdan büyük olmalı'); return; }
  const notes = document.getElementById('bi-notes')?.value || null;

  // REVIEW (ön-inceleme): çift tık toplu uygulamayı iki kez işler — kilit
  const biBtn = document.getElementById('bi-submit-btn');
  if (window._biGonderiyor) return;
  window._biGonderiyor = true;
  if (biBtn) { biBtn.disabled = true; biBtn.textContent = 'İşleniyor…'; }
  try {
    const result = await rpc('bulk_ilac', {
      p_animal_ids: animalIds,
      p_ilac_stok_id: ilacId,
      p_miktar: miktar,
      p_notlar: notes
    });

    // P7: karışık sonuç → tek modal; tekrar gönderim YALNIZ requires_ack alt kümesi
    if (Array.isArray(result?.applied) || Array.isArray(result?.requires_ack) || Array.isArray(result?.blocked)) {
      /**
       * Seçilen hayvanlar için ilac stok bilgisi, miktar, notlar ve gerekçeler içeren bir istek oluşturarak RPC çağrısı yapar.
       * @param {Array} secilen Seçilen hayvanların kimlikleri.
       * @param {Object} gerekceler Hayvanların gerekçeleri içeren bir nesne.
       * @returns {Object} RPC çağrısının sonucu.
       * @rpc bulk_ilac
       */
      const tekrar = (secilen, gerekceler) => rpc('bulk_ilac', {
        p_animal_ids: secilen,
        p_ilac_stok_id: ilacId,
        p_miktar: miktar,
        p_notlar: notes,
        p_pg_onaylar: secilen,
        p_pg_gerekce: Object.entries(gerekceler||{}).map(([h,g]) => h + ': ' + g).join(' | ') || null
      });
      if (typeof _topluSonucModal === 'function') _topluSonucModal(result, tekrar);
    }

    // P10 D4: takip nedeniyle İŞLENMEYEN satırlar — satır-bazlı onay listesi;
    // retry onaylı alt kümeyle YENİ ÇAĞRI (p_animal_ids = p_takip_onaylar =
    // onaylılar; H5 satır 7/9 alan adları — uydurma YASAK).
    const takipSatirlari = (Array.isArray(result?.takip_onay_listesi) ? result.takip_onay_listesi : [])
      .filter(r => r && r.takip_acik)
      .map(r => {
        const s = (Array.isArray(result?.takip_acik) ? result.takip_acik : []).find(t => t && t.hayvan_id === r.hayvan_id) || {};
        return {
          id: r.hayvan_id,
          kupe: s.kupe_no || r.kupe_no || '',
          tarih: (r.takip_bilgi && r.takip_bilgi.muayene_tarihi) || s.muayene_tarihi || null,
          saat: (r.takip_bilgi && r.takip_bilgi.muayene_saat) || s.muayene_saat || null,
          pgKarar: r.pg_kapi_karar || null,
        };
      });
    if (takipSatirlari.length && typeof _takipTopluSheet === 'function') {
      const takipRetry = async secilen => {
        const r2 = await rpc('bulk_ilac', {
          p_animal_ids: secilen,
          p_ilac_stok_id: ilacId,
          p_miktar: miktar,
          p_notlar: notes,
          p_takip_onaylar: secilen,
        });
        // retry sonucunda PG-ack kalan satırlar varsa mevcut P7 modalı devralır
        if (Array.isArray(r2?.applied) || Array.isArray(r2?.requires_ack) || Array.isArray(r2?.blocked)) {
          const tekrar2 = (s, g) => rpc('bulk_ilac', {
            p_animal_ids: s,
            p_ilac_stok_id: ilacId,
            p_miktar: miktar,
            p_notlar: notes,
            p_pg_onaylar: s,
            p_pg_gerekce: Object.entries(g || {}).map(([h, x]) => h + ': ' + x).join(' | ') || null
          });
          if (typeof _topluSonucModal === 'function') _topluSonucModal(r2, tekrar2);
        }
        return r2;
      };
      _takipTopluSheet(takipSatirlari, takipRetry);
    }

    const div = document.getElementById('bi-result');
    if (div) {
      const errors = result.errors || [];
      const takipEngelliSayi = Array.isArray(result?.takip_acik) ? result.takip_acik.length : 0;
      div.innerHTML = `<div style="margin-top:8px;font-size:.8rem">
        ✅ ${result.success}/${result.total} hayvana uygulandı
        ${takipEngelliSayi ? `<br>🔍 ${takipEngelliSayi} hayvan takipte — onay listesi açıldı` : ''}
        ${errors.length ? '<br>⚠️ ' + errors.map(e=>esc(e.error)).join(', ') : ''}
      </div>`;
    }
    if (result.success > 0) {
      toast(`✅ ${result.success} hayvana ilaç uygulandı`);
      // Refresh data
      pullTables(['stok','stok_hareket','islem_log']).catch(console.warn);
    }
  } catch(e) {
    toast('❌ ' + getUserMessage(e), true);
    const div = document.getElementById('bi-result');
    if (div) div.innerHTML = `<div style="margin-top:8px;font-size:.8rem;color:var(--red2)">❌ Hata: ${esc(e.message)}</div>`;
  } finally {
    window._biGonderiyor = false;
    if (biBtn) { biBtn.disabled = false; biBtn.textContent = 'Uygula'; }
  }
}

// ============================================================
// SHARED BULK SELECTION FUNCTIONS (prefix: bv or bi)
// ============================================================

// Tab switcher — works for both modals via prefix
/**
 * Belirtilen tab'ı aktif hale getirir, diğer tab'ları gizler ve ilgili buton stillerini günceller.
 * Eğer tab 'serbest' ise, serbest listesi yüklenir.
 * @param {string} prefix Tab ve bölüm ID'lerinin ön ekidir.
 * @param {string} tab Aktif edilecek tab'ın adı ('padok', 'filtre' veya 'serbest').
 * @returns {void}
 */
function bulkTabSwitch(prefix, tab) {
  try {
    ['padok','filtre','serbest'].forEach(t => {
      const sec = document.getElementById(prefix + '-section-' + t);
      const btn = document.getElementById(prefix + '-tab-' + t);
      if (sec) sec.style.display = t === tab ? '' : 'none';
      if (btn) {
        btn.style.opacity = t === tab ? '1' : '0.5';
        btn.className = t === tab ? 'btn btn-g' : 'btn btn-o';
      }
    });
    // Load serbest list on first click
    if (tab === 'serbest') loadBulkSerbest(prefix);
  } catch(e) {
    console.error('bulkTabSwitch error:', e);
  }
}

// Filter-based selection
/**
 * Mevcut filtrelenmiş hayvan listesinden (padok seçimi) belirli bir öneki (prefix) kullanılarak
 * durum ve yaş aralığına göre filtreleme yapar, seçilen hayvanların ID'lerini pencereye kaydeder
 * ve önizleme listesini günceller.
 * @param {string} prefix - Filtreleme yapılacak alanın öneki (örn: 'bv' veya 'bi').
 * @returns {void}
 */
function applyBulkFiltre(prefix) {
  // Start from current filtered list (padok selection), not all animals
  let idKey = prefix === 'bv' ? '_bvAnimalIds' : '_biAnimalIds';
  const currentIds = window[idKey] || [];
  const allAnimals = getState('animals');
  const animals = currentIds.length > 0
    ? allAnimals.filter(a => currentIds.includes(a.id))
    : allAnimals;
  const durum = document.getElementById(prefix + '-f-durum')?.value;
  const yasMin = parseInt(document.getElementById(prefix + '-f-yas-min')?.value) || 0;
  const yasMax = parseInt(document.getElementById(prefix + '-f-yas-max')?.value) || 9999;

  let filtered = animals;
  if (durum) {
    filtered = filtered.filter(a => 
      a.tohumlama_durumu === durum
    );
  }
  if (yasMin || yasMax < 9999) {
    const now = new Date();
    filtered = filtered.filter(a => {
      if (!a.dogum_tarihi) return false;
      const ayFark = (now - new Date(a.dogum_tarihi)) / (1000 * 60 * 60 * 24 * 30);
      return ayFark >= yasMin && ayFark <= yasMax;
    });
  }

  // Update animal IDs and show preview
  idKey = prefix === 'bv' ? '_bvAnimalIds' : '_biAnimalIds';
  window[idKey] = filtered.map(a => a.id);
  const count = document.getElementById(prefix + '-count');
  const list = document.getElementById(prefix + '-hayvan-list');
  if (count) count.textContent = filtered.length > 0 ? filtered.length : '';
  if (list) {
    if (!filtered.length) {
      list.style.display = 'none';
      list.innerHTML = '';
    } else {
      list.style.display = 'block';
      list.innerHTML = filtered.slice(0, 20).map(a =>
        '<span style="font-size:.72rem;background:var(--card2);padding:2px 6px;border-radius:4px;margin:2px;display:inline-block">' +
        (a.kupe_no || a.devlet_kupe || a.id) + '</span>'
      ).join('') + (filtered.length > 20 ? '<span style="font-size:.68rem;color:var(--ink3)">+' + (filtered.length - 20) + ' daha</span>' : '');
    }
  }
  toast(filtered.length + ' hayvan seçildi');
}

// Populate serbest seçim checkbox list
/**
 * Belirtilen önekli (prefix) ID'ye sahip HTML elemanını bulup, mevcut hayvan listesini (animals) bu elemanın içine checkbox'lar ve detaylar (kupe, padok, ırk) içeren etiketler olarak render eder.
 * @param {string} prefix Render edilecek liste elemanının ID'sinin başında kullanılması gereken önek (örn: "s-list" için "s").
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
function loadBulkSerbest(prefix) {
  const animals = getState('animals');
  const div = document.getElementById(prefix + '-s-list');
  if (!div) return;
  div.innerHTML = animals.map(a => {
    const kupe = a.kupe_no || a.devlet_kupe || a.id;
    return '<label style="display:flex;align-items:center;gap:6px;padding:4px;font-size:.78rem;cursor:pointer">' +
      '<input type="checkbox" value="' + a.id + '" onchange="updateBulkSerbest(\'' + prefix + '\')">' +
      '<span>' + kupe + '</span>' +
      '<span style="color:var(--ink3);font-size:.68rem">' + (a.padok || '') + ' · ' + (a.irk || '') + '</span>' +
      '</label>';
  }).join('');
}

// Filter checkbox list by search
/**
 * Belirli bir önek (prefix) içeren arama kutusundaki değere göre,
 * ilgili listedeki etiketleri (label) filtreler ve eşleşmeyenleri gizler.
 * @param {string} prefix Filtreleme yapılacak listenin ID'sinin başlangıç kısmını belirten önek.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 */
function filterBulkSerbest(prefix) {
  const q = trLower(document.getElementById(prefix + '-s-ara')?.value || '') || '';
  const labels = document.querySelectorAll('#' + prefix + '-s-list label');
  labels.forEach(l => {
    l.style.display = trLower(l.textContent).includes(q) ? '' : 'none';
  });
}

// Update selected IDs from checkboxes
/**
 * Belirli bir önek (prefix) ile başlayan seçili checkbox'ların değerlerini alıp
 * ilgili global değişkene atar ve sayısını günceller.
 * @param {string} prefix Seçili checkbox'ların ID'sinin başlangıç kısmını belirten önek.
 * @returns {void} Fonksiyon bir değer döndürmez.
 */
function updateBulkSerbest(prefix) {
  const boxes = document.querySelectorAll('#' + prefix + '-s-list input[type=checkbox]:checked');
  const idKey = prefix === 'bv' ? '_bvAnimalIds' : '_biAnimalIds';
  window[idKey] = [...boxes].map(b => b.value);
  const countEl = document.getElementById(prefix + '-s-count');
  if (countEl) countEl.textContent = window[idKey].length;
}

// ── SORUN TESPİT TOGGLE (tohumlama modalı) ──
/**
 * Sorun onay kutusunun durumuna göre başparmak öğesinin arka plan rengini günceller ve global sorunu değişkenini ayarlar.
 * @param {Object} cb - Değişikliği tetikleyen onay kutusu öğesi.
 * @returns {void}
 */
function sorunToggle(cb) {
  const thumb = document.getElementById('i-sorun-thumb');
  thumb.style.background = cb.checked ? 'var(--red2)' : 'var(--card3)';
  globalThis._insemSorunVar = cb.checked;
}

// ══════════════════════════════════════════
// BUG-059 — Seans tamamla/iptal handler'ı
// (seans planı düzenleme ve erken kapat ui.js'de: caseSeansFormAc, caseErkenKapat*)
// ══════════════════════════════════════════

// D19: vaka-kapanış özeti — N senkron vakası / M otomatik-iptal görevi > 0 ise cümle;
// hepsi 0 → null (çağıran standart toast'a düşer)
/**
 * Verilen kapanış listesi ve otomatik iptal sayısına göre özet mesajı oluşturur.
 * @param {Array} kapatilan Kapanış işlemi yapılan kayıtlar dizisi.
 * @param {number} otoBos Otomatik iptal edilen görev sayısı.
 * @returns {string|null} Oluşturulan özet mesajı veya hiç bir durum yoksa null.
 */
function _vakaKapanisOzeti(kapatilan, otoBos){
  const n = Array.isArray(kapatilan) ? kapatilan.length : 0;
  const m = otoBos | 0;
  if (!n && !m) return null;
  let s = '✅ Tohumlama kaydedildi';
  if (n) s += ' — ' + n + ' senkronizasyon protokolü tohumlama ile sonlandırıldı: '
    + kapatilan.map(v => `${v.hayvan_kupe || v.kupe_no || ''} (${v.iptal_seans ?? '?'} seans iptal)`).join(', ');
  if (m) s += (n ? ',' : ' —') + ' ' + m + ' görev otomatik iptal edildi';
  return s;
}

/**
 * Belirtilen seans ID'si için seans durumunu günceller, ilgili butonları devre dışı bırakır ve başarı/hata durumuna göre kullanıcıya bildirim gösterir.
 * Seans tamamlandıysa ilgili tablolardan verileri çeker, vaka zaman çizelgesini ve görev listesini tazeleyerek arayüzü günceller.
 * @param {string} seansId Seansın benzersiz kimlik numarası.
 * @param {boolean} uygulanmadi Seansın uygulanmadığı durumu işaretleyen bayrak.
 * @param {HTMLElement} btn Tıklanan buton elemanı.
 * @returns {void} Fonksiyon herhangi bir değer döndürmez.
 * @tablo cases (tazeleme), drug_administrations (tazeleme), gorev_log (tazeleme), stok_hareket (tazeleme), stok (tazeleme), treatment_day_uygulamalar (tazeleme), treatment_days (tazeleme)
 */
async function seansTamamla(seansId, uygulanmadi, btn) {
  if (!seansId) { toast('❌ Seans ID eksik', true); return; }
  const row = btn?.closest('.seans-row, .seans-gorev-card');
  if (row) row.querySelectorAll('button').forEach(b => { b.disabled = true; });
  if (btn) btn.textContent = '…';
  try {
    const res = await rpcSeansTamamla(seansId, uygulanmadi, null);
    if (res?._pgKapi) return;   // T3: PG kapı modalı açıldı — sahte başarı toast'u YOK (modal akışı yönetir)
    toast(uygulanmadi ? '↩ Yapılamadı işaretlendi, stok iade edildi' : '✓ Seans tamamlandı');
    // UB4: seans dönüşünde ovsync_uyari varsa uyarı sheet'i (başarı toast'ı korunur).
    try{
      const uh = (typeof _ovsyncSeansUyariHtmli==='function') ? _ovsyncSeansUyariHtmli(res) : '';
      if(uh && typeof _ovsyncUyariSheetAc==='function') _ovsyncUyariSheetAc(uh);
    }catch(e){}
    await pullTables(['treatment_day_uygulamalar', 'drug_administrations', 'stok', 'stok_hareket', 'treatment_days', 'gorev_log', 'cases']);
    // Açık görünümleri tazele
    if (_curCase) {
      await renderCaseTimeline(_curCase.id);
      _updateKapatBtn(_curCase.id);
    }
    if (_curTaskDet?.gorev_tipi === 'TEDAVI_GUN') {
      try {
        const meta = JSON.parse(_curTaskDet.aciklama || '{}');
        if (meta.day_id) await renderTedaviGunSeanslar(meta.day_id);
      } catch (e) { /* sessiz */ }
    }
    // Görev listesi görünürse tazele (seans kartları oradan tamamlanabilir)
    try {
      const _tb=document.getElementById('tasks-body');
      if(_tb && _tb.offsetParent!==null) await loadTasks(_curTaskFilter||'today',null,{skipPull:true});
      if(typeof updateTaskBadge==='function') updateTaskBadge();
    } catch(e){ /* sessiz */ }
  } catch (e) {
    // P10: yalın TAKIP_ACIK (birleşik PG_KAPI:TAKIP_ACIK api.js içinde sheet'e
    // düşer) — tam paramlı onaylı tekrar buradan; rpcSeansTamamla imzasında
    // p_takip_onay taşımadığından TEK çağrı doğrudan rpc ile kurulur (C2).
    const seansTakipRetry = birlesik => rpc('seans_tamamla', {
      p_seans_admin_id: seansId,
      p_uygulanmadi: !!uygulanmadi,
      p_not: null,
      p_pg_onay: !!birlesik,
      p_pg_gerekce: null,
      p_takip_onay: true,
    });
    const kzSeans = _curCase ? (getState('animals') || []).find(a => a && a.id === _curCase.animal_id) : null;
    if (typeof _takipAcikHata === 'function' && _takipAcikHata(e, seansTakipRetry, { kupe: kzSeans && (kzSeans.kupe_no || kzSeans.devlet_kupe) || '' })) {
      // Akış sheet'e geçti — satır butonları tekrar tıklanabilir kalsın
      // (sheet'te Vazgeç edilirse aynı seans yeniden denenemez olmasın).
      if (row) row.querySelectorAll('button').forEach(b => { b.disabled = false; });
      if (btn) btn.textContent = uygulanmadi ? '✕' : '✓ Uygulandı';
      return;
    }
    toast('❌ ' + (e.message || 'Hata'), true);
    if (row) row.querySelectorAll('button').forEach(b => { b.disabled = false; });
    if (btn) btn.textContent = uygulanmadi ? '✕' : '✓ Uygulandı';
  }
}

// ── Aşı ekle/düzenle submit (içerik-odaklı) ──
/**
 * Aşı ekleme formundaki verileri doğrulayarak yeni bir aşı kaydeder veya mevcut bir aşıyı günceller.
 * Formu önceden senkronize eder, preparat adı ve internet bağlantısı gibi zorunlu kontrolleri yapar.
 * Aşı adı, marka, etken madde, dozaj, hastalık ID'leri, protokol türü ve stok bilgileri gibi parametreleri
 * RPC çağrısı aracılığıyla işler. Başarılı işlemden sonra kullanıcıya bildirim gösterir, modalı kapatır ve
 * ilgili tabloları yeniden yükler.
 * @param {HTMLElement} btn Kayded butonu; işlemden sonra devre dışı bırakılır ve metni güncellenir.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen Promise.
 * @rpc asi_ekle, asi_guncelle
 * @tablo stok_hareket (tazeleme), stok (tazeleme), vaccine_diseases (tazeleme), vaccine_protocol_steps (tazeleme), vaccines (tazeleme)
 */
async function submitAsiEkle(btn){
  if(typeof _syncAsiForm==='function') _syncAsiForm();
  const s = _asiEdit;
  if(!s.name || !s.name.trim()){ toast('Preparat adı zorunlu',true); return; }
  if(!navigator.onLine){ toast('Aşı eklemek için internet gerekli',true); return; }
  const adimlar = [{adim_no:1, offset_gun:0, label:'1. doz'}];
  if(s.protokol_tipi==='primer_seri'){
    adimlar.push({adim_no:2, offset_gun:parseInt(s.ikinci_doz_gun)||28, label:'2. doz (primer)'});
  }
  const params = {
    p_name:s.name.trim(), p_marka:s.marka?.trim()||null, p_etken_madde:s.etken_madde?.trim()||null,
    p_dose:s.dose?parseFloat(s.dose):null, p_unit:s.unit||'ml', p_route:s.route||'SC',
    p_is_mandatory:!!s.is_mandatory, p_disease_ids:s.disease_ids||[],
    p_protokol_tipi:s.protokol_tipi||'tek_doz', p_protokol_adimlar:adimlar,
    p_repeat_interval_days:s.repeat?parseInt(s.repeat):null
  };
  if(btn){ btn.disabled=true; btn.textContent='Kaydediliyor…'; }
  try{
    // baslangic_stok/esik hem ekleme hem (stoksuz aşıya sonradan stok bağlama — Ö1) düzenlemede geçer
    params.p_baslangic_stok = s.baslangic_stok ? parseFloat(s.baslangic_stok) : null;
    params.p_esik = s.esik ? parseFloat(s.esik) : 0;
    if(s.id){
      await rpc('asi_guncelle', { p_vaccine_id:s.id, ...params });
    } else {
      await rpc('asi_ekle', params);
    }
    toast(`✅ ${s.name} kaydedildi`);
    closeM('m-asi-ekle');
    await pullTables(['vaccines','vaccine_diseases','vaccine_protocol_steps','stok','stok_hareket']).catch(()=>{});
    if(typeof loadStokPanel==='function') loadStokPanel();
  }catch(e){ toast('❌ '+getUserMessage(e),true); }
  finally{ if(btn){ btn.disabled=false; btn.textContent='💾 Kaydet'; } }
}

// ═══════════════════════════════════════════════════════════════════════
// F1 (coklu-kaydirma) Task 4 — çoklu kaydırma onay + submit + bantlı sonuç
// SPEC §4 (docs/plans/2026-09-27-coklu-kaydirma-SPEC.md):
//   k-coklu-onayla → cokluKaydirBaslat (Set/gün doğrulama + openConfirm)
//   → cokluKaydirOnayla (apiCokluKaydir → bant → pull → renderSafe → temizle)
// Bant şeması RPC dönüşüne aittir: {ok, toplam, kaydirilan, atlanan(SAYI),
//   hatalar:[{gorev_id|case_id, sebep}], detaylar:[{case_id, ilk_tarih, ...}]} —
//   bcSonucBantlari/_topluSonucModal başka yanıt şemalarına sıkı bağlı olduğundan
//   REUSE UYGUN DEĞİL (plan-review bulgusu); desen alınır, şema KENDİMİZİN.
// Sessiz başarı YASAK: atlanan/hatalar doluysa bantta mutlaka görünür.
// ═══════════════════════════════════════════════════════════════════════

// VAKA_KAYDIRILAMAZ:{"sebep":...} zarfını soyar (iç RPC SQLERRM'i); iç sebep
// yoksa ham metin döner. Saf.
/**
 * 'VAKA_KAYDIRILAMAZ:' öneki içeren metinleri JSON olarak parse ederek 'sebep' alanını döndürür;
 * parse başarısız olursa veya önek bulunamazsa ham metni döndürür.
 * @param {string} sebep Girdi metni.
 * @returns {string} Parse edilen sebep metni veya ham girdi metni.
 */
function _ckSebepMetni(sebep){
  const s = String(sebep || 'bilinmeyen hata');
  if (s.indexOf('VAKA_KAYDIRILAMAZ:') === 0) {
    try {
      const j = JSON.parse(s.slice('VAKA_KAYDIRILAMAZ:'.length));
      if (j && j.sebep) return String(j.sebep);
    } catch (e) { /* bozuk zarf → ham metin */ }
  }
  return s;
}

// Kısa nesne etiketi (uuid ilk 8 hane) — yalnız METİN taşıyıcı, tıklanabilir değil.
/**
 * Verilen kimlik değerini en fazla 8 karaktere kısaltır ve uzunsa sonuna üç nokta ekler.
 * @param {string} id Kısaltılacak veya boşaltılacak kimlik değeri.
 * @returns {string} 8 karakterden kısa olan veya 8 karakterle sonlandırılmış (üç nokta ile) string.
 */
function _ckKisaId(id){
  const s = String(id || '');
  return s.length > 8 ? s.slice(0, 8) + '…' : s;
}

// ── fix-tur1 (I-2/I-4) çözümleme yardımcıları ───────────────────────────────
// case_id → kupe haritası: cases → animal_id → hayvanlar.kupe_no/devlet_kupe.
// Hayvanlar önce state cache'inden (getState('animals')), boşsa IDB'den okunur.
// Her hata boş harita döner — bant fallback kısa-id ile devam eder (çökmez).
/**
 * Hayvan ve vaka veritabanından (IDB) veya state'den okunarak, her vakanın (case) ID'sine karşılık gelen kupe numarasını içeren bir obje döndürür.
 * @returns {Object} Vaka ID'leri anahtar, kupe numaraları değer olarak tutulan obje.
 */
async function _ckCaseKupeHaritasi(){
  const harita = {};
  try {
    let hayvanlar = getState('animals') || [];
    if (!hayvanlar.length) { try { hayvanlar = await idbGetAll('hayvanlar'); } catch (e) { hayvanlar = []; } }
    const hayvanById = {};
    (Array.isArray(hayvanlar) ? hayvanlar : []).forEach(a => { if (a && a.id) hayvanById[a.id] = a; });
    const cases = await idbGetAll('cases');
    (Array.isArray(cases) ? cases : []).forEach(c => {
      const h = c && c.animal_id ? hayvanById[c.animal_id] : null;
      const kupe = h ? (h.kupe_no || h.devlet_kupe || '') : '';
      if (c && c.id && kupe) harita[c.id] = kupe;
    });
  } catch (e) { /* IDB/state yoksa boş harita — fallback kısa-id */ }
  return harita;
}

// Vaka etiketi: kupe çözülebiliyorsa "Vaka TR-123", çözülemiyorsa kısa-id
// fallback (I-4 — ham UUID kullanıcıya gösterilmez).
/**
 * Verilen caseId için kupeHarita objesindeki kaydı kontrol eder; varsa etiketi döndürür, yoksa kısa ID'yi kullanır.
 * @param {string} caseId Vaka kimliği.
 * @param {Object} kupeHarita Kupe bilgilerini içeren nesne.
 * @returns {string} Vaka etiketi.
 */
function _ckVakaEtiketi(caseId, kupeHarita){
  const kupe = kupeHarita ? kupeHarita[caseId] : null;
  return kupe ? 'Vaka ' + kupe : 'Vaka ' + _ckKisaId(caseId);
}

// Seçim özeti (I-2 — onay metninde hayvan listesi): görev id'leri hayvan
// bazında gruplanır (görev satırı hayvan_id taşır — renderTask aynısı),
// kupe + seçili görevlerin min→max hedef_tarih aralığı listelenir.
// Görev satırı ya da hayvanı çözülemeyen id'ler "cozulemeyen" sayılır.
/**
 * Seçili görev kimlikleri için hayvan bazında özet satırları oluşturur; her hayvanın küpe numarası, hedef tarih aralığı ve görev sayısını içeren bir özet döndürür.
 * @param {Array} ids - Özeti çıkarılacak görev kimlikleri.
 * @returns {Promise<{satirlar: Array<string>, hayvanSayisi: number, cozulemeyen: number}>} Özet satırları, eşlenen hayvan sayısı ve çözülemeyen görev sayısını içeren nesne.
 */
async function _ckSecimOzeti(ids){
  const bos = { satirlar: [], hayvanSayisi: 0, cozulemeyen: ids.length };
  let gorevler = [];
  try { gorevler = await idbGetAll('gorev_log'); } catch (e) { return bos; }
  let hayvanlar = getState('animals') || [];
  if (!hayvanlar.length) { try { hayvanlar = await idbGetAll('hayvanlar'); } catch (e) { hayvanlar = []; } }
  const gorevById = {};
  (Array.isArray(gorevler) ? gorevler : []).forEach(t => { if (t && t.id) gorevById[t.id] = t; });
  const hayvanById = {};
  (Array.isArray(hayvanlar) ? hayvanlar : []).forEach(a => { if (a && a.id) hayvanById[a.id] = a; });
  const gruplar = {};   // hayvan_id → { kupe, min, max, n }
  let cozulemeyen = 0;
  ids.forEach(id => {
    const t = gorevById[id];
    if (!t) { cozulemeyen++; return; }
    const a = t.hayvan_id ? hayvanById[t.hayvan_id] : null;
    const kupe = a ? (a.kupe_no || a.devlet_kupe || '') : '';
    if (!kupe) { cozulemeyen++; return; }
    const g = gruplar[t.hayvan_id] || (gruplar[t.hayvan_id] = { kupe, min: '', max: '', n: 0 });
    g.n++;
    if (t.hedef_tarih) {
      if (!g.min || t.hedef_tarih < g.min) g.min = t.hedef_tarih;
      if (!g.max || t.hedef_tarih > g.max) g.max = t.hedef_tarih;
    }
  });
  const satirlar = Object.values(gruplar).map(g =>
    '• ' + g.kupe +
    (g.min ? (g.min === g.max ? ' · ' + fmtTarih(g.min) : ' · ' + fmtTarih(g.min) + ' → ' + fmtTarih(g.max)) : '') +
    ' (' + g.n + ' görev)');
  return { satirlar, hayvanSayisi: satirlar.length, cozulemeyen };
}

// Çoklu-kaydırma sonuç bandı — PURE, DOM'a dokunmaz (bcSonucBantlari deseni;
// band() global'i js/ui.js'ten). Üç bant sabit sırayla: Kaydırılan (green) →
// Atlanan (amber) → Hata (red); atlananlar hatalar dizisinden
// VAKA_ACIK_DEGIL süzüyle ayrılır (RPC v_atlanan sayacıyla aynı küme).
// fix-tur1 (I-4): kupeHarita (case_id → kupe, _ckCaseKupeHaritasi) verilirse
// vakalar kupe ile gösterilir; yoksa/çözülemezse kısa-id fallback.
// Hiçbir bant oluşmazsa da görünür uyarı döner — sessiz sonuç YASAK.
/**
 * Kaydırılan, atlanan ve hata içeren vaka satırlarını filtreleyerek renkli bilgi bantları oluşturur.
 * @param {Object} sonuc Kaydırma işlemi sonuçlarını içeren nesne (hatalar, detaylar, kaydirilan, atlanan vb. özelliklere sahip).
 * @param {Object} kupeHarita Vaka etiketleme işlemleri için kullanılan harita nesnesi.
 * @returns {String} Oluşturulan bilgi bantlarının HTML içeriğini içeren string.
 */
function _cokluKaydirBanti(sonuc, kupeHarita){
  const r = sonuc || {};
  const hatalar = Array.isArray(r.hatalar) ? r.hatalar : [];
  const detaylar = Array.isArray(r.detaylar) ? r.detaylar : [];
  const kaydirilan = r.kaydirilan || 0;
  const atlanan = r.atlanan || 0;
  const atlananSatirlar = hatalar.filter(h => String(h?.sebep || '').indexOf('VAKA_ACIK_DEGIL') !== -1);
  const hataSatirlari = hatalar.filter(h => String(h?.sebep || '').indexOf('VAKA_ACIK_DEGIL') === -1);

  /**
   * Verilen ikon, başlık ve alt başlık bilgilerini kullanarak stilize edilmiş bir HTML satırı oluşturur.
   * @param {string} ikon Gösterilecek ikon ifadesi.
   * @param {string} baslik Satırın ana başlık metni.
   * @param {string} sub Satırın alt başlık metni (opsiyonel).
   * @returns {string} Oluşturulan HTML satır kodu.
   */
  const satir = (ikon, baslik, sub) =>
    '<div class="arow" style="cursor:default"><div class="arow-left">' +
    '<div class="arow-id" style="font-size:.8rem">' + ikon + ' ' + escAttr(baslik) + '</div>' +
    (sub ? '<div class="arow-sub" style="font-size:.72rem">' + escAttr(sub) + '</div>' : '') +
    '</div></div>';

  const bantlar = [];
  if (kaydirilan > 0) {
    const rows = detaylar.map(d => satir('✅', _ckVakaEtiketi(d?.case_id, kupeHarita),
      (d?.ilk_tarih || d?.son_tarih)
        ? 'kalan günler ' + fmtTarih(d.ilk_tarih) + ' → ' + fmtTarih(d.son_tarih) +
          ' · ' + (d.tasinan_gun_satiri || 0) + ' gün satırı, ' + (d.tasinan_gorev || 0) + ' görev, ' + (d.tasinan_seans || 0) + ' seans'
        : ''));
    bantlar.push(band('green', kaydirilan + ' vaka kaydırıldı',
      '<div style="max-height:220px;overflow-y:auto">' + rows.join('') + '</div>'));
  }
  if (atlanan > 0 || atlananSatirlar.length) {
    const rows = atlananSatirlar.map(h => satir('⏭',
      h?.case_id ? _ckVakaEtiketi(h.case_id, kupeHarita) : 'Vaka', _ckSebepMetni(h?.sebep)));
    bantlar.push(band('amber', 'Atlanan (' + (atlanan || atlananSatirlar.length) + ')',
      '<div style="max-height:160px;overflow-y:auto">' + rows.join('') + '</div>'));
  }
  if (hataSatirlari.length) {
    const rows = hataSatirlari.map(h => satir('❌',
      h?.gorev_id ? 'Görev ' + _ckKisaId(h.gorev_id) : (h?.case_id ? _ckVakaEtiketi(h.case_id, kupeHarita) : 'Hata'),
      _ckSebepMetni(h?.sebep)));
    bantlar.push(band('red', 'Hata (' + hataSatirlari.length + ')',
      '<div style="max-height:160px;overflow-y:auto">' + rows.join('') + '</div>'));
  }
  if (!bantlar.length) {
    return band('amber', 'Hiç vaka kaydırılamadı',
      '<div class="arow" style="cursor:default"><div class="arow-left">' +
      '<div class="arow-sub" style="font-size:.72rem">Seçili görevler vakaya çözümlenemedi</div>' +
      '</div></div>');
  }
  return bantlar.join('');
}

// Bandı göster: body-seviyesi kapsayıcı (#k-coklu-sonuc). Görev listesi
// konteyneri her renderSafe'de yeniden yazıldığından bant O KONTEYNERE değil
// body'ye sabitlenir (fixed, alt-navigasyon üstünde) — renderSafe sonrası
// hayatta kalır; ✕ ile kapanır (SPEC: bant kapanmadan yeniden gönderilemez —
// kapatma _cokluKaydirBantiKapat'ta). Kapsayıcı referansı window önbelleğinde
// tutulur (ui.js _ckSecilenGorevler deseni): kapatılınca cache düşer, yeni
// koşumda TAZE bant yaratılır — eski içerik sızmaz.
/**
 * Çoklu kaydırma sonucunu göstermek için gerekli olan DOM elementini oluşturur veya mevcut olanı getirir.
 * Verilen HTML içeriğini bu elementin içine yerleştirir ve elementi görünür hale getirir.
 * @param {string} html Gösterilecek HTML içeriği.
 * @returns {HTMLElement} Çoklu kaydırma sonucunu gösteren div elementi.
 */
function _cokluKaydirBantiGoster(html){
  let el = window._ckKaydirSonucEl || null;
  if (!el || !el.parentNode) {                    // yoksa/kaldırılmışsa yeniden yarat
    el = document.createElement('div');
    el.id = 'k-coklu-sonuc';
    el.setAttribute('style',
      'position:fixed;left:12px;right:12px;bottom:calc(var(--nav,56px) + var(--safe,0px) + 58px);' +
      'z-index:9000;max-height:55vh;overflow-y:auto;border-radius:14px;background:var(--card,#fff);' +
      'box-shadow:0 8px 30px rgba(0,0,0,.25);padding:10px;display:none');
    document.body.appendChild(el);
  }
  window._ckKaydirSonucEl = el;
  el.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">' +
    '<span style="font-size:.74rem;font-weight:800;color:var(--ink)">⏩ Çoklu Kaydırma Sonucu</span>' +
    '<button type="button" data-aksiyon="coklu-sonuc-kapat" onclick="_cokluKaydirBantiKapat()" ' +
    'style="border:none;background:transparent;color:var(--ink3);font-size:.9rem;cursor:pointer;padding:2px 6px">✕</button>' +
    '</div>' + html;
  el.style.display = 'block';
  return el;
}

/**
 * Kaydırma sonucuna ait elemanı DOM'dan kaldırır ve global referansı sıfırlar.
 * @returns {void}
 */
function _cokluKaydirBantiKapat(){
  const el = window._ckKaydirSonucEl;
  if (el) el.remove();
  window._ckKaydirSonucEl = null;
}
/**
 * Çoklu kaydırma bandı Ovsync eki (UB4, saf): atlanan Ovsync görevi yoksa ''.
 * @param {Object} sonuc vaka_kalan_gunleri_kaydir_coklu dönüşü.
 * @returns {string} UA1 not HTML'i ya da ''.
 */
function _ovsyncCokluBantEki(sonuc){
  try{
    if(typeof ovsyncCokluAtlananNot!=='function') return '';
    return ovsyncCokluAtlananNot(sonuc)||'';
  }catch(e){ return ''; }
}
/**
 * Seans sonucu Ovsync uyarı HTML'i (UB4, saf): ovsync_uyari yoksa ''.
 * @param {Object} res seans_tamamla dönüşü.
 * @returns {string} UA1 sheet içeriği ya da ''.
 */
function _ovsyncSeansUyariHtmli(res){
  try{
    if(!res||!res.ovsync_uyari) return '';
    if(typeof ovsyncGecTamamlamaUyariHtml!=='function') return '';
    return ovsyncGecTamamlamaUyariHtml(res.ovsync_uyari)||'';
  }catch(e){ return ''; }
}
/**
 * Ovsync uyarı alt-sheet'i (UB4): içerik UA1'den; kutu-dışı ya da herhangi bir
 * aksiyon tıklaması kapatır (BASTAN/DUZENLE ayrıca document-seviyesi delegated
 * bağlamayla çalışır; olay kabarcığı silinen kutudan da hedefe ulaşır).
 * @param {string} html Sheet içeriği.
 * @returns {boolean} Açıldıysa true.
 */
function _ovsyncUyariSheetAc(html){
  if(typeof document==='undefined'||!document||typeof document.createElement!=='function') return false;
  try{
    let kutu=document.getElementById('ovt-uyari-bs');
    if(kutu) kutu.remove();
    kutu=document.createElement('div');
    kutu.id='ovt-uyari-bs';
    kutu.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:420;display:flex;align-items:flex-end';
    kutu.onclick=(e)=>{ if(e.target===kutu) kutu.remove(); };
    kutu.innerHTML='<div style="background:var(--card);border-radius:18px 18px 0 0;width:100%;padding:20px 16px;padding-bottom:calc(20px + env(safe-area-inset-bottom,0px))">'+String(html||'')+'</div>';
    Array.prototype.forEach.call(kutu.querySelectorAll('[data-ovt-aksiyon]'),(el)=>{
      el.addEventListener('click',()=>{ try{ kutu.remove(); }catch(e){} });
    });
    document.body.appendChild(kutu);
    return true;
  }catch(e){ return false; }
}

// Onay çubuğu → diyaloğu: Set boşsa sessiz çıkış (çubuk 0 seçimde zaten gizli);
// gün girişi tam sayı 1-31 değilse açıklayıcı toast + çıkış. Doğrulanmış gün
// _ckKaydirBekleyenGun'de Baslat→Onayla el sıkışmasıyla taşınır (dataset deseni).
// fix-tur1 (I-3): onaydan ÖNCE seçim yüklü görev kümesiyle kesiştirilir —
// kesişim-dışı id'ler Set + sessionStorage'dan düşürülür ve onay metninde
// bildirilir. fix-tur1 (I-2): onay metnine kupe + tarih aralığı listesi eklenir
// (kör onay kalkar). fix-tur1 (I-1): belirsizlik bayrağı varsa uyarı satırı
// tekrar gösterilir.
async function cokluKaydirBaslat(){
  if (window._ckKaydirKosuyor) return;                      // koşumda yeniden tetiklenmez
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const secim = window._ckSecilenGorevler || new Set();
  if (!secim.size) return;                                  // Set boş → sessiz çıkış
  const girdi = document.getElementById('k-coklu-gun');
  const ham = String((girdi && girdi.value) || '').trim();
  if (!ham) { toast('⚠️ Gün sayısı girin (1-31)', true); return; }
  const gun = Number(ham);
  if (!Number.isInteger(gun)) { toast('⚠️ Gün sayısı tam sayı olmalı (örn. 3)', true); return; }
  if (gun < 1 || gun > 31) { toast('⚠️ Gün sayısı 1-31 arasında olmalı (RPC sınırı)', true); return; }
  // I-3: seçim ∩ yüklü görevler; düşenler onayda bildirilir
  let dusen = 0;
  try {
    const gecerli = await _cokluSecimGecerliIds();
    dusen = _cokluSecimPrune(gecerli);
  } catch (e) { /* kesişim best-effort — RPC guard'ları yine devrede */ }
  const guncel = window._ckSecilenGorevler || new Set();
  if (!guncel.size) { toast('⚠️ Seçili görevler artık listede değil', true); return; }
  // I-2: hayvan listesi (kupe + tarih aralığı) — kör onayı engeller
  let ozet = { satirlar: [], hayvanSayisi: 0, cozulemeyen: 0 };
  try { ozet = await _ckSecimOzeti([...guncel]); } catch (e) { /* özet best-effort */ }
  let desc = guncel.size + ' görev +' + gun + ' gün kaydırılacak (bağlı vakaların tüm açık günleri/görevleri/seansları ve planlı tohumlaması birlikte kayar)';
  if (ozet.satirlar.length) {
    desc += '\n' + ozet.satirlar.slice(0, 8).join('\n');
    if (ozet.hayvanSayisi > 8) desc += '\n+' + (ozet.hayvanSayisi - 8) + ' hayvan daha';
  }
  if (ozet.cozulemeyen > 0) desc += '\nçözülemeyen ' + ozet.cozulemeyen + ' görev atlanacak';
  if (dusen > 0) desc += '\n' + dusen + ' görev artık listede değil — atlanacak';
  if (window._ckKaydirBelirsiz) desc += '\n⚠️ ÖNCEKİ DENEEMENİN SONUCU BELİRSİZ — görev listesinde günler güncel; emin olmadan tekrar denemeyin';
  window._ckKaydirBekleyenGun = gun;
  openConfirm('⏩ Çoklu Kaydırma Onayı', desc, cokluKaydirOnayla);
}

// Onaydaki koşum: buton disabled → apiCokluKaydir → bant → pull(RPC_TABLES
// kaydı) → renderSafe → seçim temizliği → buton serbest. rpc() hata/ok:false'ta
// throw eder. Çift-gönderim kilidi: disabled + _ckKaydirKosuyor bayrağı
// (savunma-derinliği).
// fix-tur1 (I-1): RPC İLERİ-YÖNLÜDÜR (geri alınamaz) — reject, sunucunun
// kaydetmiş ama yanıtın ağda kaybolmuş olma ihtimalini de taşır (SONUÇ
// BELİRSİZ). Bu yüzden catch yolu: (a) ÖNCE pull+renderSafe (liste gerçeği
// göstersin), (b) belirsizlik bandı + hata mesajı, (c) seçim TEMİZLENMEZ ama
// buton normal metinle serbest bırakılmaz ("⚠ Kontrol et" uyarısı) ve
// _ckKaydirBelirsiz bayrağı sonraki onayda uyarıyı tekrar gösterir.
/**
 * Seçili görevlerin (vaka) kalan günlerini belirli bir süre için kaydırma işlemini başlatır,
 * işlem sırasında kullanıcı arayüzünü kilitleyebilir, sunucu yanıtını işler,
 * sonuç durumuna göre (başarılı, belirsiz veya hata) ilgili uyarı bandlarını gösterir
 * ve işlem sonrası arayüzü serbest bırakır.
 * @returns {Promise<void>} İşlem tamamlandığında veya hata oluştuğunda çözülen Promise.
 */
async function cokluKaydirOnayla(){
  const gun = window._ckKaydirBekleyenGun;
  window._ckKaydirBekleyenGun = null;
  if (!Number.isInteger(gun) || gun < 1 || gun > 31) { toast('⚠️ Geçersiz kaydırma isteği — yeniden deneyin', true); return; }
  if (window._ckKaydirKosuyor) return;                      // çift-gönderim kilidi
  if (!navigator.onLine) { toast('⚠️ İnternet bağlantısı gerekli', true); return; }
  const ids = [...(window._ckSecilenGorevler || new Set())];
  if (!ids.length) { toast('⚠️ Seçili görev yok', true); return; }
  const tablolar = (typeof RPC_TABLES !== 'undefined' && RPC_TABLES && RPC_TABLES.vaka_kalan_gunleri_kaydir_coklu)
    ? RPC_TABLES.vaka_kalan_gunleri_kaydir_coklu
    : ['gorev_log', 'treatment_days', 'treatment_day_uygulamalar', 'islem_log'];
  window._ckKaydirKosuyor = true;
  const btn = document.getElementById('k-coklu-onayla');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Kaydırılıyor…'; }
  try {
    const sonuc = await apiCokluKaydir(ids, gun);
    // Bant ÖNCE basılır — buton ancak bant göründükten sonra serbest kalır.
    // I-4: vakalar kupe ile gösterilir (çözülemeyen → kısa-id fallback).
    const kupeHarita = await _ckCaseKupeHaritasi();
    // UB4: Ovsync'ten atlanan görevler banda eklenir (yoksa '' → bant aynen).
    let ovEk = '';
    try{ ovEk = (typeof _ovsyncCokluBantEki==='function') ? _ovsyncCokluBantEki(sonuc) : ''; }catch(e){ ovEk=''; }
    _cokluKaydirBantiGoster(_cokluKaydirBanti(sonuc, kupeHarita) + ovEk);
    await pullTables(tablolar).catch(console.warn);
    renderSafe();
    _cokluSecimTemizle();
    window._ckKaydirBelirsiz = false;                       // temiz koşum bayrağı söndürür
  } catch (e) {
    // I-1: sonuç belirsiz — önce veriyi tazele, sonra belirsizlik bandı.
    const msg = getUserMessage(e);
    window._ckKaydirBelirsiz = true;
    await pullTables(tablolar).catch(() => {});             // ağ da kopmuş olabilir — best-effort
    renderSafe();
    _cokluKaydirBantiGoster(band('amber', '⚠️ Sonuç belirsiz',
      'İşlem sunucuda uygulanmış olabilir — görev listesinde günler güncel; emin olmadan tekrar denemeyin.\nHata: ' + escAttr(msg)));
    toast('⚠️ Sonuç belirsiz — listeyi kontrol edin: ' + msg, true);
  } finally {
    window._ckKaydirKosuyor = false;
    const b = document.getElementById('k-coklu-onayla');    // renderSafe çubuğu yeniden çizmiş olabilir
    if (b) {
      b.disabled = false;
      b.textContent = window._ckKaydirBelirsiz
        ? '⚠ Kontrol et — tekrar deneme riski'
        : '⏩ Seçilenleri Kaydır';
    }
  }
}

// Çubuk onay butonunun bağlanması: buton ui.js tarafından her görev-listesi
// render'ında inline handler'sız yeniden çizildiğinden bağlama TEK
// document-seviyesi delegasyonla yapılır (data-aksiyon dataset'i — id
// interpolasyonu yok). Idempotent: guard bayrağı çift-listener'ı önler.
/**
 * 'coklu-kaydir' aksiyonuna sahip en yakın elemana tıklanıp tıklanmadığını kontrol eder ve tıklanıldıysa çoklu kaydırma işlemini başlatır.
 * @param {Event} ev - Tıklama olayını temsil eden olay nesnesi.
 * @returns {void} Hiçbir değer döndürmez.
 */
function _ckKaydirClick(ev){
  const t = ev && ev.target;
  const el = t && typeof t.closest === 'function' ? t.closest('[data-aksiyon="coklu-kaydir"]') : null;
  if (el) cokluKaydirBaslat();
}
if (!window._ckKaydirBaglandi) {
  window._ckKaydirBaglandi = true;
  document.addEventListener('click', _ckKaydirClick);
}

// ═══ OVSYNC TRENİ SONUÇ METİNLERİ (UB2: F3/F5/BOŞLUK-1/BOŞLUK-4/F11) ═══
// Saf metin üreticiler (toast/textContent'e gider; HTML'e basılmaz). Eylem
// bağlama (buton→RPC→toast) sonraki parçada; metin sözleşmesi burada pinlenir.
/**
 * TR kısa gün: "Per 3 Ara" (UTC aritmetiği; toISOString slice YOK).
 * @param {string} iso 'YYYY-MM-DD'.
 * @returns {string} Kısa gün adı + gün + ay; geçersizse ham girdi.
 */
function _ovsyncTrenTarihAd(iso){
  const G=['Paz','Pzt','Sal','Çar','Per','Cum','Cmt'];
  const A=['Oca','Şub','Mar','Nis','May','Haz','Tem','Ağu','Eyl','Eki','Kas','Ara'];
  const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso==null?'':iso));
  if(!m) return String(iso==null?'':iso);
  const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
  if(d.getUTCMonth()!==+m[2]-1||d.getUTCDate()!==+m[3]) return String(iso);
  return G[d.getUTCDay()]+' '+d.getUTCDate()+' '+A[d.getUTCMonth()];
}
/**
 * BOŞLUK-4 sonrası + F11: baştan başlat yanıtı metni. basladi:false dönüşünde
 * case_id YOKTUR (sözleşme M4:185) — metin yalnız yeniden_hedefe dayanır.
 * @param {Object} sonuc ovsync_bastan_baslat dönüşü {hedef_tarih, basladi, yeniden_hedef}.
 * @param {string} [bugunIso] TR bugünü ("bugün başladı" dalı için).
 * @returns {string} Toast/metin cümlesi.
 */
function _ovsyncBastanSonucMetni(sonuc, bugunIso){
  const s=sonuc&&typeof sonuc==='object'?sonuc:{};
  if(s.basladi===false){
    if(s.yeniden_hedef) return _ovsyncTrenTarihAd(s.yeniden_hedef)+' trenine taşındı, başlamadı.';
    return 'Bu trene binemedi — başlamadı.';
  }
  if(s.hedef_tarih){
    if(bugunIso&&String(s.hedef_tarih).slice(0,10)===String(bugunIso)) return 'bugün başladı.';
    return _ovsyncTrenTarihAd(s.hedef_tarih)+' treninde başlar.';
  }
  return 'Baştan başlatıldı.';
}
/**
 * F3 + BOŞLUK-1 sonrası: ertele/pg48 yanıtı metni — yanıttaki tarih
 * (yeni_tarih ya da uygulanan tai_hedef) söylenir; tarih yoksa genel metin.
 * @param {Object} sonuc ovsync_hayvan_ertele / ovsync_pg48_tohumla dönüşü.
 * @returns {string} Toast/metin cümlesi.
 */
function _ovsyncErteleSonucMetni(sonuc){
  const s=sonuc&&typeof sonuc==='object'?sonuc:{};
  if(s.tai_hedef) return 'PG1 + 48 s tohumlaması '+_ovsyncTrenTarihAd(s.tai_hedef)+' hedefine yazıldı.';
  if(s.yeni_tarih) return _ovsyncTrenTarihAd(s.yeni_tarih)+' tarihine ertelendi.';
  return 'Erteleme kaydedildi.';
}
/**
 * F5: toptan erteleme sonucu metni — işlenen sayısı, iptal_tai adedi,
 * basladi:false + yeniden_hedef ve ileri_vakalar görünür (sessiz başarı yok).
 * @param {Object} sonuc ovsync_tren_ertele dönüşü {islenen[] (detay: {iptal_tai[], basladi, yeniden_hedef}), ileri_vakalar[]}.
 * @returns {string} Toast/sonuç cümlesi.
 */
function _ovsyncToptanSonucMetni(sonuc){
  const s=sonuc&&typeof sonuc==='object'?sonuc:{};
  const isl=Array.isArray(s.islenen)?s.islenen.filter(Boolean):[];
  const parca=[isl.length+' hayvan işlendi.'];
  let iptal=0;
  const yeniden=[];
  isl.forEach((k)=>{
    const d=k.detay&&typeof k.detay==='object'?k.detay:null;
    if(!d) return;
    if(Array.isArray(d.iptal_tai)) iptal+=d.iptal_tai.length;
    if(d.basladi===false&&d.yeniden_hedef) yeniden.push(_ovsyncTrenTarihAd(d.yeniden_hedef));
  });
  if(iptal) parca.push(iptal+' tohumlama iptal edildi.');
  if(yeniden.length) parca.push('Başlamayanlar '+yeniden.join(', ')+' trenine taşındı.');
  const iv=Array.isArray(s.ileri_vakalar)?s.ileri_vakalar.filter(Boolean):[];
  if(iv.length){
    const kupeler=iv.map((v)=>v.kupe_no).filter((k)=>k!=null&&k!=='').map(String).join(', ');
    parca.push(iv.length+' ileri vaka yeni ritme taşındı'+(kupeler?' ('+kupeler+')':'')+'.');
  }
  return parca.join(' ');
}
