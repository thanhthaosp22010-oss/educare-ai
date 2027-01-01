module.exports = async function (req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Chỉ hỗ trợ phương thức POST" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Chưa cấu hình GEMINI_API_KEY trên Vercel!" });
  }

  const models = [
    "gemini-2.5-flash",
    "gemini-flash-latest",
    "gemini-2.5-flash-lite"
  ];

  async function callGemini(payload) {
    let rawText = "";
    let lastError = "";
    for (const model of models) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const aiRes = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await aiRes.json();
        if (!aiRes.ok) {
          lastError = data?.error?.message || `Lỗi HTTP ${aiRes.status} ở model ${model}`;
          continue;
        }
        rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        if (rawText) return { ok: true, rawText };
      } catch (e) {
        lastError = e.message;
      }
    }
    return { ok: false, error: lastError || "Không nhận được phản hồi từ Gemini Vision." };
  }

  try {
    const body = req.body || {};

    // =========================================================================
    // CHẾ ĐỘ 1: PHÂN TÍCH XEM ẢNH HIỆN TẠI LÀ BÀI MỚI HAY TRANG TIẾP NỐI
    // =========================================================================
    if (body.action === "check-page") {
      const { prevImage, currImage, studentListHint } = body;
      if (!currImage || !currImage.base64) {
        return res.status(400).json({ error: "Thiếu ảnh cần kiểm tra." });
      }

      if (!prevImage || !prevImage.base64) {
        return res.status(200).json({ sameStudent: false, studentName: "", reason: "Ảnh đầu tiên" });
      }

      const checkPrompt = `
Bạn là giáo viên đang phân loại ảnh bài kiểm tra viết tay của học sinh.
Dưới đây là 2 ảnh chụp LIÊN TIẾP:
- Ảnh 1: Trang cuối của học sinh trước đó.
- Ảnh 2: Ảnh tiếp theo cần kiểm tra.
${studentListHint ? `Danh sách tên lớp tham khảo: ${studentListHint.slice(0, 2000)}` : ""}

Hãy xác định xem **Ảnh 2** có phải là **mặt sau / trang tiếp theo của CÙNG MỘT HỌC SINH** ở Ảnh 1 hay là **bài làm mới của một học sinh khác**:
- Chọn "sameStudent": true nếu: Ảnh 2 KHÔNG có tiêu đề bài kiểm tra mới / KHÔNG ghi tên học sinh khác, nội dung câu hỏi/bài làm tiếp nối từ Ảnh 1 (ví dụ Ảnh 1 dừng ở phần trắc nghiệm/câu 3 thì Ảnh 2 làm tiếp câu 4/tự luận), hoặc nét chữ/bút mực/giấy thi khớp với Ảnh 1.
- Chọn "sameStudent": false nếu: Ảnh 2 có ghi tên học sinh KHÁC rõ ràng, hoặc có tiêu đề "BÀI KIỂM TRA / TRƯỜNG... / HỌ VÀ TÊN..." bắt đầu lại từ câu 1.

CHỈ TRẢ VỀ JSON THUẦN (không bọc \`\`\`json):
{
  "sameStudent": true,
  "studentName": "Tên học sinh đọc được trên Ảnh 2 (nếu có, không có để rỗng)",
  "reason": "Giải thích ngắn gọn"
}
`.trim();

      const payload = {
        contents: [
          {
            parts: [
              { text: checkPrompt },
              { inline_data: { mime_type: prevImage.mimeType || "image/jpeg", data: prevImage.base64 } },
              { inline_data: { mime_type: currImage.mimeType || "image/jpeg", data: currImage.base64 } }
            ]
          }
        ],
        generationConfig: { temperature: 0.1, maxOutputTokens: 512 }
      };

      const result = await callGemini(payload);
      if (!result.ok) {
        return res.status(200).json({ sameStudent: false, studentName: "", reason: "Lỗi phân tích, tách riêng cho an toàn" });
      }
      try {
        const parsed = JSON.parse(result.rawText.replace(/```json|```/g, "").trim());
        return res.status(200).json(parsed);
      } catch {
        return res.status(200).json({ sameStudent: false, studentName: "", reason: "Không đọc được JSON phân loại" });
      }
    }

    // =========================================================================
    // CHẾ ĐỘ 2: CHẤM BÀI (1 ẢNH HOẶC NHIỀU ẢNH ĐÃ GOM CỦA CÙNG 1 HỌC SINH)
    // =========================================================================
    const {
      examsText,
      images,
      imageBase64,
      mimeType,
      step1Prompt,
      step2Prompt,
      gradingPrompt,
      commentPrompt,
      step4Prompt,
      studentListHint
    } = body;

    const imageList = Array.isArray(images) && images.length
      ? images
      : (imageBase64 ? [{ base64: imageBase64, mimeType: mimeType || "image/jpeg" }] : []);

    if (!examsText || !imageList.length) {
      return res.status(400).json({ error: "Thiếu dữ liệu Đề/Đáp án hoặc ảnh bài làm." });
    }

    const multiPageNote = imageList.length > 1
      ? `\n[QUAN TRỌNG - BÀI LÀM GỒM ${imageList.length} ẢNH / NHIỀU MẶT GIẤY]\nToàn bộ ${imageList.length} ảnh đính kèm dưới đây là các trang hoặc mặt giấy KHÁC NHAU của CÙNG MỘT HỌC SINH (mặt sau có thể không ghi lại tên). Hãy đọc nối tiếp tất cả ${imageList.length} ảnh, tổng hợp toàn bộ bài làm rồi CHẤM CHUNG 1 ĐIỂM TỔNG DUY NHẤT và 1 lời nhận xét chung.\n`
      : "";

    const prompt = `
Bạn là giáo viên chấm bài kiểm tra giàu kinh nghiệm tại Việt Nam.
Hãy đọc RẤT KỸ ảnh chụp bài làm của học sinh (bao gồm cả chữ viết tay, phần khoanh tròn, phần gạch xóa/sửa lại) và đối chiếu chính xác với bộ ĐỀ & ĐÁP ÁN gốc dưới đây.
${multiPageNote}
[BỘ ĐỀ THI & ĐÁP ÁN GỐC (CÓ THỂ GỒM NHIỀU MÃ ĐỀ)]
${examsText.slice(0, 45000)}

${step1Prompt ? `[YÊU CẦU RIÊNG BƯỚC 1 - VỀ ĐỀ THI & ĐÁP ÁN]\n${step1Prompt}\n` : ""}
${studentListHint ? `[GỢI Ý DANH SÁCH LỚP ĐỂ ĐỐI CHIẾU TÊN ĐỌC TỪ ẢNH]\n${studentListHint.slice(0, 3000)}\n` : ""}
${step2Prompt ? `[YÊU CẦU RIÊNG BƯỚC 2 - VỀ NHẬN DIỆN & GHÉP TÊN HỌC SINH]\n${step2Prompt}\n` : ""}

[YÊU CẦU CHẤM ĐIỂM BỔ SUNG CỦA GIÁO VIÊN (BƯỚC 3)]
${gradingPrompt || "Chấm kỹ từng câu, đọc rõ phần sửa lại của học sinh."}

[CHUYÊN XỬ LÝ CHỮ VIẾT TAY XẤU, KHÓ ĐỌC & LỖI CHÍNH TẢ]
- Học sinh có thể viết chữ rất xấu, nguệch ngoạc, nét dính nhau, mờ, gạch xóa nhiều, thiếu dấu thanh hoặc viết sai chính tả tiếng Việt do ảnh hưởng phát âm địa phương.
- TRƯỚC KHI CHẤM, hãy đọc kỹ từng câu kết hợp với ngữ cảnh câu hỏi và từ khóa chuyên môn trong Đề/Đáp án để giải mã đúng ý học sinh định diễn đạt.
- KHÔNG được trừ điểm hoặc đánh sai chỉ vì chữ xấu hay sai lỗi chính tả nhỏ nếu ý khoa học vẫn đúng và nhận ra được.
- Nếu có chữ/con số quá mờ hoặc hoàn toàn không thể đọc chắc chắn, KHÔNG đoán bừa làm thiệt học sinh: hãy ghi rõ "[CẦN GV KIỂM TRA LẠI]" ở ghi chú câu đó và đặt "needsReview": true.

[NGUYÊN TẮC CHẤM BẮT BUỘC - KHÔNG LÀM THIỆT HỌC SINH]
1. Tự nhận diện Mã đề / Đề số trên bài làm của học sinh để đối chiếu ĐÚNG đáp án của đề đó.
2. Nếu học sinh gạch bỏ đáp án cũ và viết/khoanh lại rõ ràng đáp án mới thì chấm theo đáp án mới.
3. Với câu tự luận hoặc trả lời ngắn: nếu học sinh diễn đạt tương đương ý đúng trong đáp án hoặc làm cách khác đúng khoa học thì vẫn cho đủ điểm, không tự ý trừ điểm oan.
4. Tính tổng điểm thật chính xác theo biểu điểm.

[YÊU CẦU ĐÁNH GIÁ & NHẬN XÉT THEO THÔNG TƯ 22/2021/TT-BGDĐT]
- Đánh giá mức đạt: Tốt (>= 8.0), Khá (6.5 - 7.9), Đạt (5.0 - 6.4), Chưa đạt (< 5.0) — hoặc điều chỉnh nếu biểu điểm khác thang 10.
- Viết 1 lời nhận xét CÁ NHÂN HÓA riêng cho đúng bài làm này: nêu cụ thể ưu điểm (làm tốt phần/câu nào), hạn chế cụ thể (sai câu nào, lỗi gì) và hướng khắc phục. Tuyệt đối KHÔNG viết chung chung rập khuôn để không học sinh nào giống học sinh nào.
${commentPrompt ? `- Yêu cầu riêng về nhận xét của giáo viên: ${commentPrompt}` : ""}
${step4Prompt ? `- Yêu cầu bổ sung khi trình bày bảng điểm/tóm tắt (Bước 4): ${step4Prompt}` : ""}

CHỈ TRẢ VỀ JSON THUẦN (không bọc trong \`\`\`json), đúng cấu trúc sau:
{
  "studentName": "Họ và tên học sinh đọc được trên bài (nếu mờ ghi 'Chưa rõ tên')",
  "className": "Lớp đọc được (không có thì để rỗng)",
  "examCode": "Mã đề hoặc Đề số nhận diện được",
  "totalScore": 8.5,
  "ratingTT22": "Tốt",
  "needsReview": false,
  "commentTT22": "Lời nhận xét cá nhân hóa riêng biệt theo Thông tư 22/2021...",
  "detailSummary": "Tóm tắt ngắn gọn: đúng câu nào, sai câu nào (kèm cảnh báo nếu có chữ quá mờ)",
  "htmlTable": "<table><thead><tr><th>Câu</th><th>Nội dung AI đọc được</th><th>Đáp án đúng</th><th>Điểm</th><th>Ghi chú</th></tr></thead><tbody>...</tbody></table>"
}
`.trim();

    const parts = [
      { text: prompt },
      ...imageList.map(img => ({
        inline_data: {
          mime_type: img.mimeType || "image/jpeg",
          data: img.base64
        }
      }))
    ];

    const payload = {
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 8192
      }
    };

    const result = await callGemini(payload);
    if (!result.ok) {
      return res.status(500).json({ error: result.error });
    }

    const cleaned = result.rawText.replace(/```json|```/g, "").trim();

    try {
      const parsed = JSON.parse(cleaned);
      return res.status(200).json(parsed);
    } catch {
      return res.status(200).json({
        studentName: "Chưa rõ tên",
        className: "",
        examCode: "",
        totalScore: 0,
        ratingTT22: "",
        needsReview: true,
        commentTT22: result.rawText,
        detailSummary: "Không phân tích được JSON chuẩn, xem chi tiết bên dưới.",
        htmlTable: `<p>${result.rawText.replace(/\n/g, "<br>")}</p>`
      });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message || "Lỗi máy chủ khi chấm bài." });
  }
};
