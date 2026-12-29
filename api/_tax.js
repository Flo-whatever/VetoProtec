// Règles de TVA / identifiants fiscaux. Recalculé côté serveur à chaque
// paiement — on ne fait jamais confiance au calcul du navigateur.
// Doit rester aligné avec la section "Taxes" de cart.html et en/cart.html.
//
// Principe (vente de biens expédiés depuis la France, prix catalogue HT).
// Le pays qui compte est le pays de LIVRAISON.
//  - France + Monaco : TVA 20 % pour tous (particuliers comme entreprises) ;
//    n° de TVA français obligatoire pour les entreprises.
//  - Autre pays de l'UE, particulier : TVA française 20 % (ventes à distance
//    UE sous le seuil de 10 000 €/an).
//  - Autre pays de l'UE, entreprise : n° de TVA du pays de livraison
//    OBLIGATOIRE et validé par VIES → 0 % (autoliquidation).
//  - Hors UE (UK, Suisse, Amériques, DOM-TOM…) : 0 % (exportation). Les
//    entreprises doivent fournir leur identifiant fiscal (dédouanement).
//  - Particulier au Royaume-Uni : commande minimale de 135 £ de
//    marchandises, sinon la TVA UK devrait être collectée par le vendeur.

export const VAT_RATE = 0.20;

// Seuil UK de 135 £ converti en € avec une marge (≈ 0,85 £/€). Valeur des
// marchandises après remises, hors frais de port et hors taxes.
export const UK_MIN_GOODS_EUR = 160;

// Pays de l'UE (noms tels qu'envoyés par les <select> du panier) → préfixe TVA.
export const EU_VAT_PREFIX = {
  France: 'FR', Germany: 'DE', Belgium: 'BE', Luxembourg: 'LU', Netherlands: 'NL',
  Austria: 'AT', Spain: 'ES', Italy: 'IT', Portugal: 'PT', Ireland: 'IE',
  Denmark: 'DK', Sweden: 'SE', Finland: 'FI', Greece: 'EL', Malta: 'MT',
  Cyprus: 'CY', Poland: 'PL', 'Czech Republic': 'CZ', Hungary: 'HU',
  Slovakia: 'SK', Romania: 'RO', Bulgaria: 'BG', Croatia: 'HR', Slovenia: 'SI',
  Estonia: 'EE', Latvia: 'LV', Lithuania: 'LT',
};

// Monaco fait partie du territoire fiscal français pour la TVA.
const FRENCH_VAT_TERRITORY = new Set(['France', 'Monaco']);

const MESSAGES = {
  fr: {
    type: 'Merci d\'indiquer si vous êtes un particulier ou une entreprise.',
    ukMin: (eur) => `Pour les particuliers au Royaume-Uni, la commande minimale est de 135 £ (${eur} € HT de produits, hors livraison).`,
    viesDown: 'Le service européen de vérification des numéros de TVA (VIES) est momentanément indisponible. Merci de réessayer dans quelques minutes.',
    vatCountry: 'Le numéro de TVA doit être celui du pays de livraison.',
    vatInvalid: 'Numéro de TVA intracommunautaire non reconnu par VIES. Merci de le vérifier.',
    euIdRequired: 'Le numéro de TVA intracommunautaire est obligatoire pour une entreprise livrée dans l\'UE (hors France).',
    frIdRequired: 'Le numéro de TVA est obligatoire pour une entreprise.',
    frInvalid: 'Numéro de TVA français invalide : FR suivi de 2 chiffres (clé) et du SIREN (9 chiffres), ex. FR40303265045.',
    idRequired: 'L\'identifiant fiscal de l\'entreprise est obligatoire pour une livraison hors UE (dédouanement).',
    ein: 'EIN invalide : 9 chiffres attendus (ex. 12-3456789).',
    bn: 'BN invalide : 9 chiffres attendus (ex. 123456789 ou 123456789RT0001).',
    'gb-vat': 'Numéro de TVA UK invalide : GB suivi de 9 ou 12 chiffres.',
    abn: 'ABN invalide : 11 chiffres attendus (ex. 51 824 753 556).',
    ubn: 'Numéro d\'entreprise taïwanais (UBN) invalide : 8 chiffres attendus.',
    'tax-id': 'Identifiant fiscal manquant ou trop court.',
  },
  en: {
    type: 'Please tell us whether you are an individual or a business.',
    ukMin: (eur) => `For individuals in the United Kingdom, the minimum order is £135 (€${eur} excl. VAT of products, excluding shipping).`,
    viesDown: 'The EU VAT number validation service (VIES) is temporarily unavailable. Please try again in a few minutes.',
    vatCountry: 'The VAT number must belong to the delivery country.',
    vatInvalid: 'EU VAT number not recognised by VIES. Please check it.',
    euIdRequired: 'An EU VAT number is required for businesses delivered in the EU (outside France).',
    frIdRequired: 'A VAT number is required for businesses.',
    frInvalid: 'Invalid French VAT number: FR followed by a 2-digit key and the 9-digit SIREN, e.g. FR40303265045.',
    idRequired: 'The company tax ID is required for deliveries outside the EU (customs clearance).',
    ein: 'Invalid EIN: 9 digits expected (e.g. 12-3456789).',
    bn: 'Invalid BN: 9 digits expected (e.g. 123456789 or 123456789RT0001).',
    'gb-vat': 'Invalid UK VAT number: GB followed by 9 or 12 digits.',
    abn: 'Invalid ABN: 11 digits expected (e.g. 51 824 753 556).',
    ubn: 'Invalid Taiwan Unified Business Number (UBN): 8 digits expected.',
    'tax-id': 'Tax ID missing or too short.',
  },
};
function msg(locale) { return MESSAGES[locale === 'fr' ? 'fr' : 'en']; }

export function isEuCountry(country) {
  return FRENCH_VAT_TERRITORY.has(country) || Object.hasOwn(EU_VAT_PREFIX, country);
}

// Type d'identifiant fiscal demandé à une entreprise selon le pays de livraison.
export function taxIdKind(country) {
  if (FRENCH_VAT_TERRITORY.has(country)) return { kind: 'fr-vat', required: true };
  if (Object.hasOwn(EU_VAT_PREFIX, country)) return { kind: 'eu-vat', required: true };
  if (country === 'United Kingdom') return { kind: 'gb-vat', required: true };
  if (country === 'United States') return { kind: 'ein', required: true };
  if (country === 'Canada') return { kind: 'bn', required: true };
  if (country === 'Australia') return { kind: 'abn', required: true };
  if (country === 'Taiwan') return { kind: 'ubn', required: true };
  return { kind: 'tax-id', required: true };
}

export function normalizeTaxId(value) {
  return String(value || '').toUpperCase().replace(/[\s.\-]/g, '');
}

// N° de TVA français : FR + clé (2) + SIREN (9). Clé numérique contrôlée
// localement : (12 + 3 × (SIREN mod 97)) mod 97. Pas d'appel VIES : en
// France la TVA est due dans tous les cas, le numéro ne change pas le prix.
export function isValidFrVat(id) {
  const m = /^FR([0-9A-Z]{2})(\d{9})$/.exec(id);
  if (!m) return false;
  if (/^\d{2}$/.test(m[1])) return Number(m[1]) === (12 + 3 * (Number(m[2]) % 97)) % 97;
  return true; // anciennes clés alphanumériques : format seul
}

// Vérifie le format d'un identifiant hors UE. Renvoie un message d'erreur ou null.
export function checkTaxIdFormat(kind, raw, locale = 'fr') {
  const id = normalizeTaxId(raw);
  const ok = {
    ein: /^\d{9}$/.test(id),
    bn: /^\d{9}([A-Z]{2}\d{4})?$/.test(id),
    'gb-vat': /^(GB)?(\d{9}|\d{12})$/.test(id),
    abn: /^\d{11}$/.test(id),
    ubn: /^\d{8}$/.test(id),
    'tax-id': id.length >= 4,
  }[kind];
  return ok === false ? msg(locale)[kind] : null;
}

// Interroge VIES (service officiel de la Commission européenne).
// Renvoie { status: 'valid' | 'invalid' | 'unavailable', reason, countryCode, vatNumber }.
export async function checkVies(rawVat, deliveryCountry) {
  const expectedPrefix = EU_VAT_PREFIX[deliveryCountry];
  let id = normalizeTaxId(rawVat);
  if (!expectedPrefix || expectedPrefix === 'FR') return { status: 'invalid', reason: 'country' };
  // Accepte le numéro avec ou sans préfixe pays (GR accepté pour la Grèce).
  if (/^[A-Z]{2}/.test(id)) {
    const prefix = id.slice(0, 2) === 'GR' ? 'EL' : id.slice(0, 2);
    if (prefix !== expectedPrefix) return { status: 'invalid', reason: 'country' };
    id = id.slice(2);
  }
  if (!/^[0-9A-Z]{2,13}$/.test(id)) return { status: 'invalid', reason: 'format' };

  try {
    const res = await fetch('https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ countryCode: expectedPrefix, vatNumber: id }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({}));
    if (typeof data.valid !== 'boolean') {
      console.error('VIES unavailable:', res.status, JSON.stringify(data).slice(0, 300));
      return { status: 'unavailable' };
    }
    return { status: data.valid ? 'valid' : 'invalid', reason: 'vies', countryCode: expectedPrefix, vatNumber: id };
  } catch (err) {
    console.error('VIES error:', err);
    return { status: 'unavailable' };
  }
}

// Calcule le régime fiscal de la commande.
//  customerType : 'individual' | 'business'
//  goodsNet     : marchandises après remises, HT, hors port (€)
// Renvoie { ok: true, rate, regime, taxIdKind, taxId } ou { ok: false, code, error }.
export async function computeTax({ customerType, deliveryCountry, taxId, goodsNet, locale = 'fr' }) {
  const m = msg(locale);
  if (customerType !== 'individual' && customerType !== 'business') {
    return { ok: false, code: 'type', error: m.type };
  }

  if (customerType === 'individual') {
    if (deliveryCountry === 'United Kingdom' && goodsNet < UK_MIN_GOODS_EUR) {
      return { ok: false, code: 'uk-min', error: m.ukMin(UK_MIN_GOODS_EUR) };
    }
    if (isEuCountry(deliveryCountry)) return { ok: true, rate: VAT_RATE, regime: 'vat-fr' };
    return { ok: true, rate: 0, regime: 'export' };
  }

  const { kind, required } = taxIdKind(deliveryCountry);
  const id = normalizeTaxId(taxId);

  if (kind === 'fr-vat') {
    if (!id) return { ok: false, code: 'id-required', error: m.frIdRequired };
    const frId = /^\d{11}$/.test(id) ? 'FR' + id : id;
    if (!isValidFrVat(frId)) return { ok: false, code: 'id-format', error: m.frInvalid };
    return { ok: true, rate: VAT_RATE, regime: 'vat-fr', taxIdKind: kind, taxId: frId };
  }

  if (kind === 'eu-vat') {
    if (!id) return { ok: false, code: 'id-required', error: m.euIdRequired };
    const vies = await checkVies(id, deliveryCountry);
    if (vies.status === 'valid') {
      return { ok: true, rate: 0, regime: 'reverse-charge', taxIdKind: kind, taxId: vies.countryCode + vies.vatNumber };
    }
    if (vies.status === 'unavailable') return { ok: false, code: 'vies-unavailable', error: m.viesDown };
    return { ok: false, code: 'vat-invalid', error: vies.reason === 'country' ? m.vatCountry : m.vatInvalid };
  }

  if (required && !id) return { ok: false, code: 'id-required', error: m.idRequired };
  const formatError = checkTaxIdFormat(kind, id, locale);
  if (formatError) return { ok: false, code: 'id-format', error: formatError };
  // Identifiant « autre pays » conservé tel que saisi (format local, ex. CHE-123.456.789).
  const displayId = kind === 'tax-id' ? String(taxId).trim().slice(0, 40) : id;
  return { ok: true, rate: 0, regime: 'export', taxIdKind: kind, taxId: displayId };
}

export const TAX_ID_LABELS = {
  'fr-vat': 'N° TVA',
  'eu-vat': 'N° TVA intracom',
  'gb-vat': 'UK VAT',
  ein: 'EIN',
  bn: 'BN',
  abn: 'ABN',
  ubn: 'UBN',
  'tax-id': 'Tax ID',
};

export const REGIME_LABELS = {
  'vat-fr': 'TVA 20 %',
  'reverse-charge': 'Autoliquidation — art. 262 ter I CGI / art. 138 directive 2006/112/CE',
  export: 'Exonération — exportation, art. 262 I CGI',
};
