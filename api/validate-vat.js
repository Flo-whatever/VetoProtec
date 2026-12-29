import { computeTax } from './_tax.js';

// Vérification en direct du régime fiscal pour le panier (n° de TVA UE via
// VIES, format EIN/BN/…). create-payment refait le même calcul : cette
// réponse ne sert qu'à l'affichage.
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const { customerType, deliveryCountry, taxId, locale } = req.body || {};
  try {
    // Le minimum UK (particuliers) dépend du panier : contrôlé ailleurs.
    const result = await computeTax({ customerType, deliveryCountry, taxId, goodsNet: Infinity, locale });
    return res.status(200).json(result);
  } catch (err) {
    console.error('Validate VAT error:', err);
    return res.status(500).json({ ok: false, error: locale === 'fr' ? 'Erreur serveur' : 'Server error' });
  }
}
