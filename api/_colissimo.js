// Génération automatique des étiquettes Colissimo (Web Service
// d'Affranchissement, API REST v2 — doc « Flexibilité Expédition »).
//
// Activé seulement si :
//  - COLISSIMO_API_KEY, ou COLISSIMO_CONTRACT_NUMBER + COLISSIMO_PASSWORD,
//    sont définis dans les variables d'environnement Vercel ;
//  - tous les poids de PACKAGE_CONFIG sont renseignés.
// Sinon les commandes passent normalement, sans étiquette (le mail admin
// l'indique).
import { COUNTRY_ISO } from './_countries.js';
import { EU_VAT_PREFIX } from './_tax.js';

const ENDPOINT = 'https://ws.colissimo.fr/sls-ws/SlsServiceWSRest/2.0/generateLabel';

// ── À RENSEIGNER ───────────────────────────────────────────────────────────
export const PACKAGE_CONFIG = {
  // Poids unitaire emballé de chaque produit, en kg (null = non renseigné →
  // aucune étiquette générée).
  weightsKg: {
    petholder: null,
    'petholder-rose': null,
    'petholder-vert': null,
    petanesth: null,
    'petanesth-legacy': null,
    'petties-rose': null,
    'petties-bleu': null,
    'petties-vert': null,
  },
  // Poids du carton / calage ajouté une fois par colis, en kg.
  packagingKg: null,
  // Livraison avec signature (DOS) à partir de ce montant de produits HT en €.
  // null = toujours sans signature (DOM).
  signatureFromEur: null,
  // PDF_10x15_300dpi (étiquette 10×15) ou PDF_A4_300dpi (feuille A4).
  outputPrintingType: 'PDF_10x15_300dpi',
};

export const SENDER = {
  companyName: 'VETO PROTEC',
  line2: '28 rue de la Division Leclerc',
  zipCode: '91160',
  city: 'Saulx-les-Chartreux',
  countryCode: 'FR',
  email: 'contact@vetoprotec.fr',
};
// ───────────────────────────────────────────────────────────────────────────

// Étape 1 : France, Monaco et UE (pas de déclaration douanière CN23).
// Hors UE et outre-mer : étiquette à créer à la main pour l'instant.
export function isLabelDestination(country) {
  return country === 'France' || country === 'Monaco' || Object.hasOwn(EU_VAT_PREFIX, country);
}

function credentials() {
  if (process.env.COLISSIMO_API_KEY) return { apiKey: process.env.COLISSIMO_API_KEY };
  if (process.env.COLISSIMO_CONTRACT_NUMBER && process.env.COLISSIMO_PASSWORD) {
    return { contractNumber: process.env.COLISSIMO_CONTRACT_NUMBER, password: process.env.COLISSIMO_PASSWORD };
  }
  return null;
}

// Raison pour laquelle aucune étiquette ne sera générée, ou null.
export function labelSkipReason(order) {
  if (!credentials()) return 'identifiants Colissimo non configurés dans Vercel';
  if (!order || !order.shipping) return 'adresse de livraison détaillée indisponible pour cette commande';
  if (!isLabelDestination(order.shipping.country)) return 'destination hors France/UE : étiquette (et CN23) à créer manuellement';
  const missing = order.items
    .filter(({ productId }) => typeof PACKAGE_CONFIG.weightsKg[productId] !== 'number')
    .map(({ productId }) => productId);
  if (missing.length) return `poids non renseigné pour : ${[...new Set(missing)].join(', ')}`;
  if (typeof PACKAGE_CONFIG.packagingKg !== 'number') return 'poids de l\'emballage non renseigné';
  return null;
}

export function parcelWeightKg(items) {
  const goods = items.reduce((sum, { productId, quantity }) => sum + PACKAGE_CONFIG.weightsKg[productId] * Number(quantity), 0);
  return Math.round((goods + PACKAGE_CONFIG.packagingKg) * 100) / 100;
}

// Découpe une adresse en lignes de 35 caractères max (contrainte Colissimo).
function splitLine(text, max = 35) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w.slice(0, max);
    else if ((cur + ' ' + w).length <= max) lines[lines.length - 1] = cur + ' ' + w;
    else lines.push(w.slice(0, max));
  }
  return lines;
}

function parisDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()); // AAAA-MM-JJ
}

// Construit le corps JSON de generateLabel à partir de la commande enregistrée.
export function buildLabelRequest(order, paymentId) {
  const s = order.shipping;
  const [line2, line3] = splitLine(s.address);
  const name = String(order.customerName || '').trim().slice(0, 35);
  const signature = typeof PACKAGE_CONFIG.signatureFromEur === 'number' && order.goodsNet >= PACKAGE_CONFIG.signatureFromEur;

  const address = {
    ...(order.customerType === 'business' ? { companyName: name } : { lastName: name }),
    line2,
    ...(line3 ? { line3 } : {}),
    countryCode: COUNTRY_ISO[s.country],
    city: String(s.city).trim().slice(0, 35),
    zipCode: String(s.postcode).trim(),
    ...(order.email ? { email: order.email } : {}),
    ...(order.phone ? { phoneNumber: order.phone.replace(/[^\d+]/g, '').slice(0, 15) } : {}),
  };

  const cred = credentials() || {};
  return {
    ...(cred.contractNumber ? { contractNumber: cred.contractNumber, password: cred.password } : {}),
    outputFormat: { x: 0, y: 0, outputPrintingType: PACKAGE_CONFIG.outputPrintingType },
    letter: {
      service: {
        productCode: signature ? 'DOS' : 'DOM',
        depositDate: parisDate(),
        orderNumber: paymentId,
        commercialName: 'VetoProtec',
      },
      parcel: { weight: parcelWeightKg(order.items) },
      sender: { senderParcelRef: paymentId.slice(0, 17), address: SENDER },
      addressee: { address },
    },
  };
}

// La réponse est en multipart/mixed (MTOM/XOP) : une partie JSON, puis
// l'étiquette (et éventuellement la CN23) en binaire.
export function parseMultipart(buffer, contentType) {
  const m = /boundary="?([^";]+)"?/i.exec(contentType || '');
  if (!m) return { json: JSON.parse(buffer.toString('utf8')), attachments: [] };
  const boundary = Buffer.from('--' + m[1]);
  const parts = [];
  let start = buffer.indexOf(boundary);
  while (start !== -1) {
    const next = buffer.indexOf(boundary, start + boundary.length);
    if (next === -1) break;
    parts.push(buffer.subarray(start + boundary.length, next));
    start = next;
  }
  let json = null;
  const attachments = [];
  for (let part of parts) {
    const sep = part.indexOf('\r\n\r\n');
    if (sep === -1) continue;
    const headers = part.subarray(0, sep).toString('utf8');
    let body = part.subarray(sep + 4);
    if (body.subarray(-2).toString() === '\r\n') body = body.subarray(0, -2);
    if (/content-type:\s*application\/json/i.test(headers) && !json) {
      json = JSON.parse(body.toString('utf8'));
    } else {
      const id = (/content-id:\s*<?([^>\r\n]+)>?/i.exec(headers) || [])[1] || '';
      attachments.push({ id, body });
    }
  }
  return { json, attachments };
}

// Appelle Colissimo. Renvoie { parcelNumber, labelPdf: Buffer, cn23Pdf?: Buffer }.
export async function generateLabel(order, paymentId) {
  const cred = credentials();
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cred && cred.apiKey ? { apiKey: cred.apiKey } : {}),
    },
    body: JSON.stringify(buildLabelRequest(order, paymentId)),
    signal: AbortSignal.timeout(20000),
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  let parsed;
  try {
    parsed = parseMultipart(buffer, res.headers.get('content-type'));
  } catch {
    throw new Error(`Réponse Colissimo illisible (HTTP ${res.status}) : ${buffer.toString('utf8').slice(0, 300)}`);
  }
  const { json, attachments } = parsed;
  const errors = (json?.messages || []).filter((msg) => msg.type === 'ERROR');
  if (!res.ok || errors.length || !json?.labelV2Response?.parcelNumber) {
    const detail = errors.map((e) => `${e.id} ${e.messageContent}`).join(' ; ') || `HTTP ${res.status}`;
    throw new Error(`Colissimo a refusé l'étiquette : ${detail}`);
  }
  const pdfs = attachments.filter((a) => a.body.subarray(0, 5).toString() === '%PDF-');
  if (!pdfs.length) throw new Error('Colissimo n\'a pas renvoyé de PDF d\'étiquette.');
  return {
    parcelNumber: json.labelV2Response.parcelNumber,
    labelPdf: pdfs[0].body,
    cn23Pdf: pdfs[1]?.body,
  };
}

export function trackingUrl(parcelNumber) {
  return `https://www.laposte.fr/outils/suivre-vos-envois?code=${encodeURIComponent(parcelNumber)}`;
}
