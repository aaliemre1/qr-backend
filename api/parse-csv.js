// CSV'nin ilk satirlarini Gemini'ye analiz ettirip yapisal bir JSON semasi dondurur.
// Harici bagimlilik yok: Node'un global fetch'i kullaniliyor.

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

// Denenecek modeller, oncelik sirasiyla. Kotasi 0 olan modelleri (429) veya
// artik var olmayan modelleri (404) atlayip siradakine gecmek icin kullanilir.
const MODEL_CANDIDATES = [
  "models/gemini-flash-lite-latest",
  "models/gemini-flash-latest",
  "models/gemini-3.5-flash-lite",
  "models/gemini-3.5-flash",
];

// Aday modelleri sirayla dener. Ilk basarili (200) yaniti dondurur.
// 429 (kota) veya 404 (model yok) durumunda siradaki adaya gecer.
// Baska bir hata (400, 500 vb.) alinirsa hemen o hatayla doner.
async function callGeminiWithFallback(key, requestBody) {
  let lastError = null;

  for (const modelName of MODEL_CANDIDATES) {
    const geminiUrl = `${GEMINI_API_BASE}/${modelName}:generateContent`;
    const geminiRes = await fetch(geminiUrl, {
      method: "POST",
      headers: {
        "x-goog-api-key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });

    if (geminiRes.ok) {
      return { ok: true, modelName, response: geminiRes };
    }

    const detail = await geminiRes.text();
    lastError = { modelName, status: geminiRes.status, message: detail };

    if (geminiRes.status === 429 || geminiRes.status === 404) {
      continue;
    }

    return { ok: false, fatal: true, ...lastError };
  }

  return { ok: false, fatal: false, ...lastError };
}

// CORS basliklari her yanitta ayarlanir (hata yanitlari dahil).
function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "https://aaliemre1.github.io");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export default async function handler(req, res) {
  setCors(res);

  try {
    // Preflight istegi: govde olmadan 204.
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Sadece POST destekleniyor" });
    }

    // Govde bazi calisma ortamlarinda ham string olarak gelebilir.
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: "Gecersiz JSON govdesi" });
      }
    }

    const sample = body?.sample;
    if (!sample) {
      return res.status(400).json({ error: "'sample' alani zorunludur" });
    }

    // Anahtar yalnizca ortam degiskeninden okunur, koda gomulmez.
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      return res.status(500).json({ error: "API anahtari yapilandirilmamis" });
    }

    const PROMPT =
      "Asagidaki CSV ornegini analiz et. Su alanlari iceren BIR JSON dondur, baska hicbir sey yazma: " +
      "demandColumn (talep miktari sutununun 0-tabanli indeksi, yoksa null), " +
      "orderDateColumn (siparis tarihi sutun indeksi ya da null), " +
      "deliveryDateColumn (teslim tarihi sutun indeksi ya da null), " +
      "dateFormat ('YYYY-MM-DD', 'DD.MM.YYYY' gibi ya da null), " +
      "decimalSeparator ('.' veya ','), " +
      "hasHeader (true/false). CSV ornegi:\n\n" +
      sample;

    const result = await callGeminiWithFallback(key, {
      contents: [{ parts: [{ text: PROMPT }] }],
      // Modelden dogrudan JSON metni istiyoruz.
      generationConfig: { responseMimeType: "application/json" },
    });

    if (!result.ok) {
      if (result.fatal) {
        return res.status(result.status).json({
          error: "Gemini API hatasi",
          status: result.status,
          message: result.message,
          model: result.modelName,
        });
      }

      // Hicbir aday model basarili olmadi (hepsi 429/404).
      return res.status(502).json({
        error: "Hicbir Gemini modeli kullanilamadi",
        lastModel: result.modelName,
        lastStatus: result.status,
        lastMessage: result.message,
        triedModels: MODEL_CANDIDATES,
      });
    }

    const data = await result.response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!text) {
      return res.status(502).json({ error: "Model gecersiz yanit dondurdu" });
    }

    // Model bazen bozuk/eksik JSON uretebilir; bunu 502 olarak raporla.
    let schema;
    try {
      schema = JSON.parse(text);
    } catch {
      return res.status(502).json({ error: "Model gecersiz yanit dondurdu" });
    }

    // Semayi oldugu gibi istemciye ilet.
    return res.status(200).json(schema);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
