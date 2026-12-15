import { productName, monogram } from "#lib/shared/brand";
import type { GameCommentView as Comment } from "#lib/shared/comment-view";
import type { MatchView } from "#lib/shared/game-view";

async function asset(path?: string) {
  if (!path || !path.startsWith("/") || path.startsWith("//")) return;
  const img = new Image();
  img.src = path;
  try {
    await img.decode();
    return img;
  } catch {
    return;
  }
}

function lines(c: CanvasRenderingContext2D, text: string, width: number) {
  const out: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    if (c.measureText(current + " " + word).width <= width) {
      current = current ? current + " " + word : word;
      continue;
    }
    if (current) out.push(current);
    current = "";
    for (const char of word) {
      if (c.measureText(current + char).width > width) {
        out.push(current);
        current = "";
      }
      current += char;
    }
  }
  if (current) out.push(current);
  return out;
}
export async function makeStory(
  view: MatchView,
  items: Comment[],
  names: string[],
  es: boolean,
) {
  const {
    identity: teams,
    timing: { result },
  } = view;
  if (!result || !items.length) throw new Error("Missing result");
  const [stadium, home, away, ...gifs] = await Promise.all([
    asset("/assets/night-stadium.webp"),
    asset(teams.homeTeamLogo),
    asset(teams.awayTeamLogo),
    ...items.map((m) =>
      asset(m.gif === null ? undefined : "/gifs/" + m.gif + ".webp"),
    ),
  ]);
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1920;
  const c = canvas.getContext("2d")!;
  c.fillStyle = "#09131d";
  c.fillRect(0, 0, 1080, 1920);
  if (stadium) {
    c.drawImage(stadium, 0, 192, 1080, 610);
    c.fillStyle = "#07111a70";
    c.fillRect(0, 192, 1080, 610);
  }
  const center = (
    text: string,
    x: number,
    y: number,
    font: number,
    max = 930,
    color = "#f4f7fb",
  ) => {
    c.textAlign = "center";
    c.font = "750 " + font + "px archivo, sans-serif";
    c.fillStyle = color;
    c.fillText(text, x, y, max);
  };
  center(monogram, 350, 135, 72, 155, "#d7ff34");
  center(productName, 623, 134, 56, 360);
  center(teams.competition.toUpperCase() + "   ·   FINAL", 540, 294, 36);
  center(result.homeScore + "–" + result.awayScore, 540, 530, 150, 390);
  if (home) c.drawImage(home, 110, 360, 190, 190);
  if (away) c.drawImage(away, 780, 360, 190, 190);
  center(teams.homeTeam, 205, 634, 44, 350);
  center(teams.awayTeam, 875, 634, 44, 350);
  for (const [i, m] of items.entries()) {
    const single = items.length === 1,
      y = single ? 760 : 728 + i * 500,
      h = single ? 848 : 468;
    c.fillStyle = "#182a3c";
    c.beginPath();
    c.roundRect(68, y, 944, h, 36);
    c.fill();
    c.textAlign = "left";
    c.font = "700 32px archivo, sans-serif";
    c.fillStyle = "#d7ff34";
    c.fillText(
      m.phase === "before"
        ? es
          ? "ANTES DEL PARTIDO"
          : "BEFORE KICKOFF"
        : es
          ? "DESPUÉS DEL PARTIDO"
          : "AFTER FULL TIME",
      116,
      y + 75,
    );
    let text = m.body.replace(/@[\p{L}\p{N}._-]+/gu, "@…");
    for (const name of names) {
      if (name)
        text = text.replaceAll(
          new RegExp(
            "(?<![\\p{L}\\p{N}])" +
              name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
              "(?![\\p{L}\\p{N}])",
            "giu",
          ),
          "…",
        );
    }
    text = text.replace(/…\.+/gu, "…");
    const gif = gifs[i];
    const width = gif && text ? 594 : 838;
    let font = single ? 78 : 60,
      wrapped: string[] = [];
    do {
      c.font = "700 " + font + "px archivo, sans-serif";
      wrapped = lines(c, text, width);
      if (wrapped.length * font * 1.16 <= h - 154) break;
      font -= 2;
    } while (font >= 16);
    c.fillStyle = "#fff";
    wrapped.forEach((line, n) =>
      c.fillText(line, 116, y + 120 + font + n * font * 1.16, width),
    );
    if (gif) {
      const w = text ? 223 : Math.min(650, (h - 150) * 1.43);
      c.drawImage(
        gif,
        text ? 735 : 540 - w / 2,
        y + h / 2 + 32 - w * 0.35,
        w,
        w * 0.7,
      );
    }
  }
  center(
    location.hostname === "localhost" ? "telodije.tendo.ar" : location.host,
    540,
    1810,
    33,
    900,
    "#b4c5d9",
  );
  return new Promise<File>((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(new File([blob], "story.png", { type: "image/png" }))
          : reject(new Error("PNG")),
      "image/png",
    ),
  );
}
