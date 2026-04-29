const express = require("express");
const multer = require("multer");
const fs = require("fs");
const { fromPath } = require("pdf2pic");
const Tesseract = require("tesseract.js");
const Anthropic = require("@anthropic-ai/sdk");
const cors = require("cors");
require("dotenv").config();

const app = express();
app.use(cors());
app.use(express.static("public"));

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

const upload = multer({ dest: "uploads/" });

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

let quizHistory = [];

// 🔹 Convert PDF → Images
async function convertPDFtoImages(filePath) {
  const convert = fromPath(filePath, {
    density: 300,
    saveFilename: "page",
    savePath: "./uploads",
    format: "png",
    width: 1600,
    height: 2000,
  });

  let images = [];

  for (let i = 1; i <= 8; i++) {
    try {
      const page = await convert(i);
      images.push(page.path);
    } catch {
      break;
    }
  }

  return images;
}

// 🔹 OCR
async function extractText(images) {
  let text = "";

  for (let img of images) {
    console.log("📸 OCR:", img);
    const result = await Tesseract.recognize(img, "eng");
    text += result.data.text + "\n";
  }

  return text;
}

// 🔹 Clean
function cleanText(text) {
  return text
    .replace(/\n+/g, " ")
    .replace(/[^a-zA-Z0-9.,: ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 🔹 Chunk
function chunkText(text, size = 2500) {
  let chunks = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.substring(i, i + size));
  }
  return chunks;
}

// 🔥 FILTER BAD QUESTIONS
function isRelevant(question) {
  const keywords = [
    "arduino",
    "sensor",
    "led",
    "circuit",
    "resistor",
    "ultrasonic",
    "temperature",
    "humidity",
    "ir",
    "motor",
    "display",
    "breadboard",
  ];

  const q = question.toLowerCase();

  return keywords.some(k => q.includes(k));
}

// 🔥 MAIN API
app.post("/generate-quiz", upload.single("pdf"), async (req, res) => {
  try {
    const filePath = req.file.path;

    const images = await convertPDFtoImages(filePath);
    const rawText = await extractText(images);

    console.log("📝 OCR SAMPLE:", rawText.slice(0, 300));

    const cleaned = cleanText(rawText);
    const chunks = chunkText(cleaned);

    let allQuestions = [];
    let attempts = 0;

    while (allQuestions.length < 5 && attempts < 5) {
      attempts++;

      const chunk = chunks[attempts % chunks.length] || cleaned;
      const seed = Math.floor(Math.random() * 100000);

      const response = await client.messages.create({
        model: "claude-sonnet-4-20250514",
        max_tokens: 1000,
        temperature: 1,
        messages: [
          {
            role: "user",
            content: `
You are a robotics quiz generator.

STRICT RULES:
- ONLY generate questions about Arduino, sensors, circuits
- DO NOT generate general knowledge questions
- DO NOT generate unrelated topics (space, history, etc.)
- Generate EXACTLY 5 questions
- Output ONLY JSON

Seed: ${seed}

Format:
[
 {
  "question": "string",
  "options": ["A","B","C","D"],
  "answer": "string"
 }
]

Content:
${chunk}
            `,
          },
        ],
      });

      const reply = response.content?.[0]?.text || "";
      console.log("🤖 Claude RAW:", reply);

      const match = reply.match(/\[[\s\S]*\]/);

      if (match) {
        try {
          const parsed = JSON.parse(match[0]);

          // 🔥 FILTER IRRELEVANT
          const filtered = parsed.filter(q => isRelevant(q.question));

          allQuestions.push(...filtered);

        } catch {
          console.log("❌ JSON parse error");
        }
      }
    }

    // remove duplicates
    const unique = [];
    const seen = new Set();

    for (let q of allQuestions) {
      if (!seen.has(q.question)) {
        unique.push(q);
        seen.add(q.question);
      }
    }

    const finalQuestions = unique.slice(0, 5);

    if (finalQuestions.length === 0) {
      throw new Error("AI failed to generate relevant questions");
    }

    quizHistory.push({
      id: Date.now(),
      quiz: finalQuestions,
    });

    fs.unlinkSync(filePath);

    res.json({ quiz: finalQuestions });

  } catch (err) {
    console.error("🔥 ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// history
app.get("/quiz-history", (req, res) => {
  res.json(quizHistory);
});

app.listen(5000, () => {
  console.log("🚀 Server running on http://localhost:5000");
});