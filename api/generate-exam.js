module.exports = async function (req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Chưa cấu hình GEMINI_API_KEY trên Vercel!" });
  }

  try {
    const { prompt, useWebSearch } = req.body || {};
    if (!prompt) {
      return res.status(400).json({ error: "Thiếu nội dung prompt." });
    }

    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 8192
      }
    };

    if (useWebSearch) {
     //payload.tools = [{ google_search: {} }];
    }

    const models = [
      "gemini-flash-latest",
      "gemini-3.5-flash",
      "gemini-3.5-flash-lite"
    ];

    let data = null;
    let lastError = "Lỗi khi gọi Gemini API";

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      data = await response.json();

      if (response.ok) {
        break;
      }

      lastError = data?.error?.message || lastError;

      if (response.status !== 503 && response.status !== 429) {
        return res.status(response.status).json({ error: lastError });
      }
    }

    if (!data?.candidates) {
      return res.status(503).json({ error: lastError });
    }


    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return res.status(200).json({ result: text });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Lỗi máy chủ nội bộ" });
  }
};
