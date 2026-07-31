// CSV'nin ilk satirlarini Gemini'ye analiz ettirip yapisal bir JSON semasi dondurur.
// Harici bagimlilik yok: Node'un global fetch'i kullaniliyor.

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const FALLBACK_MODEL = "models/gemini-flash-latest";

// Modeli sabit yazmak yerine kullanilabilir modeller arasindan dinamik secer.
// Oncelik: adinda "flash-lite" gecen -> adinda "flash" gecen -> generateContent destekleyen ilk model.
async function resolveModelName(key) {
  let listRes;
  try {
    listRes = await fetch(`${GEMINI_API_BASE}/models`, {
      headers: { "x-goog-api-key": key },
    });
  } catch {
    return { modelName: FALLBACK_MODEL, availableModels: null };
  }

  if (!listRes.ok) {
    return { modelName: FALLBACK_MODEL, availableModels: null };
  }

  const listData = await listRes.json();
  const models = (listData?.models || []).filter((m) =>
    m?.supportedGenerationMethods?.includes("generateContent")
  );
  const availableModels = models.map((m) => m.name);

  const flashLite = models.find((m) => m.name?.includes("flash-lite"));
  const flash = models.find((m) => m.name?.includes("flash"));
  const chosen = flashLite || flash || models[0];

  return {
    modelName: chosen?.name || FALLBACK_MODEL,
    availableModels,
  };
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

    const { modelName, availableModels } = await resolveModelName(key);
    const geminiUrl = `${GEMINI_API_BASE}/${modelName}:generateContent`;

    const geminiRes = await fetch(geminiUrl, {
      method: "POST",
      headers: {
        "x-goog-api-key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPT }] }],
        // Modelden dogrudan JSON metni istiyoruz.
        generationConfig: { responseMimeType: "application/json" },
      }),
    });

    if (!geminiRes.ok) {
      const detail = await geminiRes.text();
      return res.status(geminiRes.status).json({
        error: "Gemini API hatasi",
        status: geminiRes.status,
        message: detail,
        model: modelName,
        availableModels,
      });
    }

    const data = await geminiRes.json();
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
