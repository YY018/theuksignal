import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

// Instagram portrait (4:5), the largest feed image size.
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
const FONT = "Arial, Helvetica, sans-serif";

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (char) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;",
  })[char]);
}

export function wrapText(text, maxLength = 26, maxLines = 5) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  let consumed = 0;
  for (const word of words) {
    if (`${line} ${word}`.trim().length > maxLength && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else {
      line = `${line} ${word}`.trim();
    }
    consumed += 1;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (consumed < words.length) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = `${last.length < maxLength ? last : last.slice(0, maxLength - 1)}…`;
  }
  return lines;
}

function overlaySvg({ title, description, sourceName, category, label, slide, credit, hasPhoto }) {
  const headlineLines = wrapText(title, 28, description ? 4 : 5);
  const descriptionLines = description ? wrapText(description, 54, 3) : [];
  const headlineSize = 56;
  const headlineGap = 66;
  const descriptionGap = 40;

  // Laid out bottom-up: credit row, source line, description, headline.
  const creditY = CARD_HEIGHT - 60;
  const sourceY = creditY - 58;
  const descriptionEndY = sourceName ? sourceY - 58 : creditY - 58;
  const descriptionStartY = descriptionEndY - (descriptionLines.length - 1) * descriptionGap;
  const headlineEndY = descriptionLines.length ? descriptionStartY - 62 : descriptionEndY;
  const headlineStartY = headlineEndY - (headlineLines.length - 1) * headlineGap;
  const fadeTop = Math.max(0, headlineStartY - 300);

  const headline = headlineLines.map((line, index) =>
    `<text x="72" y="${headlineStartY + index * headlineGap}" fill="#ffffff" font-size="${headlineSize}" font-family="${FONT}" font-weight="700">${escapeXml(line)}</text>`,
  ).join("");
  const body = descriptionLines.map((line, index) =>
    `<text x="72" y="${descriptionStartY + index * descriptionGap}" fill="#ffffff" fill-opacity=".88" font-size="30" font-family="${FONT}">${escapeXml(line)}</text>`,
  ).join("");
  const source = sourceName
    ? `<rect x="72" y="${sourceY - 34}" width="6" height="44" rx="3" fill="#9d86ff"/>
      <text x="94" y="${sourceY}" xml:space="preserve" fill="#ffffff" font-size="28" font-family="${FONT}"><tspan font-weight="700">Source: ${escapeXml(shortLabel(sourceName, 34))}</tspan><tspan fill-opacity=".75">  ·  full article link in caption</tspan></text>`
    : "";
  const pill = (label || `DAILY SIGNAL • ${category}`).toUpperCase();
  const pillWidth = Math.round(pill.length * 16 + 52);
  const counter = slide ? `${slide.index}/${slide.total}` : "";
  const swipe = slide && slide.index < slide.total ? "Swipe →" : "";
  return `
    <svg width="${CARD_WIDTH}" height="${CARD_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#151b3d"/><stop offset="100%" stop-color="#6b3f8c"/>
        </linearGradient>
        <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
          <stop offset="35%" stop-color="#000000" stop-opacity=".6"/>
          <stop offset="100%" stop-color="#000000" stop-opacity=".94"/>
        </linearGradient>
        <linearGradient id="topfade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#000000" stop-opacity=".55"/>
          <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${hasPhoto ? "" : `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#bg)"/>`}
      <rect y="0" width="${CARD_WIDTH}" height="220" fill="url(#topfade)"/>
      <rect y="${fadeTop}" width="${CARD_WIDTH}" height="${CARD_HEIGHT - fadeTop}" fill="url(#fade)"/>
      <rect x="60" y="60" width="${pillWidth}" height="54" rx="27" fill="#7354d6"/>
      <text x="84" y="96" fill="#ffffff" font-size="24" font-family="${FONT}" font-weight="700" letter-spacing="2">${escapeXml(pill)}</text>
      ${counter ? `<rect x="${CARD_WIDTH - 170}" y="60" width="110" height="54" rx="27" fill="#000000" fill-opacity=".55"/>
      <text x="${CARD_WIDTH - 115}" y="96" text-anchor="middle" fill="#ffffff" font-size="26" font-family="${FONT}" font-weight="700">${escapeXml(counter)}</text>` : ""}
      ${headline}
      ${body}
      ${source}
      <text x="72" y="${creditY}" fill="#ffffff" fill-opacity=".6" font-size="21" font-family="${FONT}">${escapeXml(credit || "")}</text>
      ${swipe ? `<text x="${CARD_WIDTH - 72}" y="${creditY}" text-anchor="end" fill="#ffffff" fill-opacity=".85" font-size="26" font-family="${FONT}" font-weight="700">${swipe}</text>` : ""}
    </svg>`;
}

function shortLabel(text, maxLength) {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/**
 * Renders a 1080x1350 news card: headline, optional short description and "Source: …" credit.
 * With `photo` (image bytes) the photo fills the background; otherwise a gradient is used.
 * `slide` ({ index, total }) adds an "n/total" counter (unused for single posts).
 */
export async function createCard({
  id, title, category, outputDirectory, description = "", sourceName = "", label = "",
  photo = null, credit = "", slide = null, fileName = `${id}.jpg`,
}) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const overlay = Buffer.from(overlaySvg({
    title, description, sourceName, category, label, slide, credit, hasPhoto: Boolean(photo),
  }));
  const base = photo
    ? sharp(photo).rotate().resize(CARD_WIDTH, CARD_HEIGHT, { fit: "cover", position: "attention" })
    : sharp({ create: { width: CARD_WIDTH, height: CARD_HEIGHT, channels: 3, background: "#151b3d" } });
  const filePath = path.join(outputDirectory, fileName);
  await base.composite([{ input: overlay, top: 0, left: 0 }]).jpeg({ quality: 88, mozjpeg: true }).toFile(filePath);
  return filePath;
}
