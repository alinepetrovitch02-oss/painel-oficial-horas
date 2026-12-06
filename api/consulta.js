const SPREADSHEET_ID = "12xySs3rAxCTSAtBBbJMzceCUhXlTktz6rdJoJa6HfSM";

// Abas da planilha oficial.
const DECEMBER_SHEET = "December Leaderboard";
const NOVEMBER_SHEET = "November Leaderboard";
const BONUS_SHEET = "10-Day Bonus (Nov 25 - Dec 4)";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = text[i + 1];
    if (c === '"') {
      if (quoted && next === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell); cell = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && next === "\n") i++;
      row.push(cell);
      if (row.some(v => String(v).trim() !== "")) rows.push(row);
      row = []; cell = "";
    } else {
      cell += c;
    }
  }
  row.push(cell);
  if (row.some(v => String(v).trim() !== "")) rows.push(row);
  return rows;
}

function normalize(value) {
  return String(value ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function findHeaderIndex(headers, candidates) {
  const normalized = headers.map(normalize);
  return normalized.findIndex(h => candidates.some(c => h === normalize(c)));
}

function parseHours(value) {
  if (value === null || value === undefined || String(value).trim() === "") return 0;
  const s = String(value).trim().toLowerCase().replace(/,/g, ".");
  const clock = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (clock) return Number(clock[1]) + Number(clock[2]) / 60 + Number(clock[3] || 0) / 3600;
  const hm = s.match(/^(\d+(?:\.\d+)?)\s*h(?:oras?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:utos?)?)?)?$/);
  if (hm) return Number(hm[1]) + Number(hm[2] || 0) / 60;
  const minutesOnly = s.match(/^(\d+(?:\.\d+)?)\s*m(?:in(?:utos?)?)?$/);
  if (minutesOnly) return Number(minutesOnly[1]) / 60;
  const numeric = s.match(/^(\d+(?:\.\d+)?)\s*h?$/);
  if (numeric) return Number(numeric[1]);
  return 0;
}

function formatSheetHours(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "Indisponível";
  if (/h(?:oras?)?$/i.test(raw)) return raw;
  return `${raw.replace(/\s+/g, "")}h`;
}

function formatMinutes(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  return Math.round(parseHours(raw) * 60);
}

async function readSheet(sheetName) {
  const url = new URL(`https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq`);
  url.searchParams.set("tqx", "out:csv");
  url.searchParams.set("sheet", sheetName);
  url.searchParams.set("_", String(Date.now()));
  const response = await fetch(url, {
    headers: { Accept: "text/csv", "Cache-Control": "no-cache" },
    cache: "no-store",
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`A aba "${sheetName}" respondeu com HTTP ${response.status}.`);
  const csv = await response.text();
  if (!csv || csv.trim().length < 10 || csv.includes("google.visualization.Query.setResponse")) {
    throw new Error(`Não foi possível obter a aba "${sheetName}" em CSV. Confira o nome e o compartilhamento da aba.`);
  }
  return parseCsv(csv);
}

// Localiza cabeçalhos pelo nome, sem depender da posição fixa das colunas.
function extractLeaderboard(rows, email) {
  let headerRowIndex = -1;
  let cols = null;
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const h = rows[i];
    const candidate = {
      email: findHeaderIndex(h, ["Email", "E-mail", "User Email"]),
      total: findHeaderIndex(h, ["Total Hrs", "Total Hours", "Total Horas"]),
      accepted: findHeaderIndex(h, ["Accepted Hrs", "Accepted Hours", "Horas aceitas", "Horas aprovadas"]),
      pending: findHeaderIndex(h, ["Pending Hrs", "Pending Hours", "Horas pendentes", "Horas em análise"]),
      rejected: findHeaderIndex(h, ["Rejected Hrs", "Rejected Hours", "Horas rejeitadas"]),
      status: findHeaderIndex(h, ["Account Status", "Status da conta", "Status"])
    };
    if (candidate.email >= 0 && candidate.total >= 0 && candidate.accepted >= 0 &&
        candidate.pending >= 0 && candidate.rejected >= 0 && candidate.status >= 0) {
      headerRowIndex = i;
      cols = candidate;
      break;
    }
  }
  if (headerRowIndex < 0) throw new Error("Não localizei todos os cabeçalhos de horas, e-mail e status nesta aba.");

  const records = rows.slice(headerRowIndex + 1)
    .map((row, index) => ({
      email: String(row[cols.email] ?? "").trim().toLowerCase(),
      approvedRaw: row[cols.accepted],
      pendingRaw: row[cols.pending],
      rejectedRaw: row[cols.rejected],
      totalRaw: row[cols.total],
      status: normalize(row[cols.status]),
      // A primeira linha após o cabeçalho recebe a posição 1 no ranking.
      rank: index + 1
    }))
    .filter(r => EMAIL_RE.test(r.email));

  const target = records.find(r => r.email === email);
  const toPayload = r => ({
    approved: formatSheetHours(r.approvedRaw),
    pending: formatSheetHours(r.pendingRaw),
    rejected: formatSheetHours(r.rejectedRaw),
    totalHours: String(r.totalRaw ?? "").trim() || "Indisponível",
    totalMinutes: formatMinutes(r.totalRaw),
    approvedMinutes: formatMinutes(r.approvedRaw),
    pendingMinutes: formatMinutes(r.pendingRaw),
    rejectedMinutes: formatMinutes(r.rejectedRaw)
  });

  return {
    target: target ? { ...toPayload(target), status: target.status, rank: target.rank } : null,
    total: records.length
  };
}

function findBonusRank(rows, email) {
  let emailCol = -1, start = 0;
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const col = findHeaderIndex(rows[i], ["Email", "E-mail", "User Email"]);
    if (col >= 0) { emailCol = col; start = i + 1; break; }
  }
  if (emailCol < 0) throw new Error("Não localizei a coluna de e-mail na aba do Day Bônus.");
  const list = rows.slice(start)
    .map(row => String(row[emailCol] ?? "").trim().toLowerCase())
    .filter(e => EMAIL_RE.test(e));
  const idx = list.indexOf(email);
  return { status: idx >= 0 ? "ok" : "not_found", rank: idx >= 0 ? idx + 1 : null, total: list.length };
}

function accountStatus(status) {
  if (["active", "ativa", "ativo"].includes(status)) return "active";
  if (["inactive", "inativa", "inativo", "disabled", "deactivated", "desativada", "desativado"].includes(status)) return "inactive";
  return "unknown";
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Digite um e-mail válido." });

  try {
    // Dezembro e novembro são lidos separadamente. Uma falha no bônus não derruba a consulta.
    const [decResult, novResult, bonusResult] = await Promise.allSettled([
      readSheet(DECEMBER_SHEET),
      readSheet(NOVEMBER_SHEET),
      readSheet(BONUS_SHEET)
    ]);

    if (decResult.status === "rejected" && novResult.status === "rejected") {
      throw new Error(`Não foi possível ler dezembro nem novembro. Dezembro: ${decResult.reason?.message || "erro"} Novembro: ${novResult.reason?.message || "erro"}`);
    }

    const decemberData = decResult.status === "fulfilled"
      ? extractLeaderboard(decResult.value, email) : null;
    const novemberData = novResult.status === "fulfilled"
      ? extractLeaderboard(novResult.value, email) : null;

    const dec = decemberData?.target || null;
    const nov = novemberData?.target || null;
    if (!dec && !nov) {
      return res.status(404).json({ error: "E-mail não encontrado nas abas de dezembro nem de novembro. Confira o endereço e tente novamente." });
    }

    const bonus = bonusResult.status === "fulfilled"
      ? findBonusRank(bonusResult.value, email)
      : { status: "unavailable", rank: null, total: 0 };

    const currentStatus = accountStatus(dec?.status || nov?.status || "");
    return res.status(200).json({
      email,
      period: "Dados atuais",
      december: dec,
      november: nov,
      decemberRank: dec?.rank ?? null,
      decemberTotal: decemberData?.total ?? 0,
      decemberStatus: dec ? "ok" : (decemberData ? "not_found" : "unavailable"),
      rank: nov?.rank ?? null,
      bonusRank: bonus.rank,
      bonusTotal: bonus.total,
      bonusStatus: bonus.status,
      accountStatus: currentStatus,
      accountActive: currentStatus === "active",
      fetchedAt: new Date().toISOString(),
      source: "Planilha oficial"
    });
  } catch (error) {
    console.error("Falha na consulta à planilha:", error.message);
    return res.status(503).json({
      error: "Não foi possível ler a planilha oficial agora. Verifique os nomes das abas e tente novamente."
    });
  }
};
