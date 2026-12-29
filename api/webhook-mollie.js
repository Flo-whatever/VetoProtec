import pkg from '@mollie/api-client';
import { redis } from './_kv.js';
import { REGIME_LABELS } from './_tax.js';
import { labelSkipReason, generateLabel, trackingUrl } from './_colissimo.js';
const { createMollieClient } = pkg;

const mollie = createMollieClient({
  apiKey: process.env.MOLLIE_API_KEY,
});

const processedPayments = new Set();

const PRODUCTS = {
  petholder: { name: 'PetHolder (Bleu)', price: 55.0 },
  'petholder-rose': { name: 'PetHolder (Rose)', price: 55.0 },
  'petholder-vert': { name: 'PetHolder (Vert)', price: 55.0 },
  petanesth: { name: 'PetAnesth', price: 119.0 },
  'petanesth-legacy': { name: 'PetAnesth (ancien modele)', price: 59.0 },
  'petties-rose': { name: 'PetTies (Rose)', price: 20.0 },
  'petties-bleu': { name: 'PetTies (Bleu)', price: 20.0 },
  'petties-vert': { name: 'PetTies (Vert)', price: 20.0 },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeParseItems(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Invalid metadata.items JSON:', raw);
    return [];
  }
}

function parseStored(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value; // @upstash/redis désérialise déjà le JSON
}

// Étiquette Colissimo : renvoie { parcelNumber, labelPdfBase64 } ou { error }.
// Mise en cache dans Redis pour ne jamais générer deux étiquettes pour un
// même paiement (Mollie peut rappeler le webhook).
async function getOrCreateLabel(paymentId) {
  try {
    const cached = parseStored(await redis.get('label:' + paymentId));
    if (cached && cached.parcelNumber) return cached;

    const order = parseStored(await redis.get('order:' + paymentId));
    const skip = labelSkipReason(order);
    if (skip) return { error: skip, skipped: true };

    const label = await generateLabel(order, paymentId);
    const stored = { parcelNumber: label.parcelNumber, labelPdfBase64: label.labelPdf.toString('base64') };
    await redis.set('label:' + paymentId, JSON.stringify(stored), { ex: 60 * 60 * 24 * 30 });
    return stored;
  } catch (err) {
    console.error(`Colissimo label failed for ${paymentId}:`, err);
    return { error: err.message || String(err) };
  }
}

async function sendEmail(payload) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Resend failed (${response.status}): ${text}`);
  }

  return response.json().catch(() => null);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).end();
  }

  const id = req.body?.id;
  if (!id || typeof id !== 'string') {
    console.error('Missing or invalid payment id:', req.body);
    return res.status(400).end();
  }

  // Éviter un double traitement : la mémoire ne suffit pas (plusieurs
  // instances serverless), on s'appuie sur Redis.
  if (processedPayments.has(id)) {
    console.log(`Payment ${id} already processed — skipping`);
    return res.status(200).end();
  }
  try {
    if (await redis.get('done:' + id)) {
      processedPayments.add(id);
      console.log(`Payment ${id} already processed (redis) — skipping`);
      return res.status(200).end();
    }
    const locked = await redis.set('lock:' + id, '1', { nx: true, ex: 120 });
    if (!locked) {
      console.log(`Payment ${id} being processed by another call — retry later`);
      return res.status(409).end(); // Mollie réessaiera
    }
  } catch (err) {
    console.error('Redis unavailable for idempotency check:', err);
  }

  const releaseLock = () => redis.del('lock:' + id).catch(() => {});

  try {
    const payment = await mollie.payments.get(id);

    if (!payment || payment.status !== 'paid') {
      console.log(`Payment ${id} status: ${payment?.status}`);
      await releaseLock();
      return res.status(200).end();
    }

    const refundedAmount = parseFloat(payment.amountRefunded?.value || '0');
    if (refundedAmount > 0) {
      console.log(`Payment ${id} refunded — skipping`);
      await releaseLock();
      return res.status(200).end();
    }

    const meta = payment.metadata || {};

    const customerName = meta.customerName || 'Client';
    const customerEmail = meta.customerEmail || '';
    const billingAddress = meta.billingAddress || 'Not provided';
    const shippingAddress = meta.shippingAddress || billingAddress;
    // taxId : nouveau format ("EIN 123456789"…) ; vatNumber : paiements créés avant.
    const taxId = meta.taxId || meta.vatNumber || '';
    const customerType = meta.customerType || '';
    const vatRegime = REGIME_LABELS[meta.vatRegime] || '';
    const shippingFee = meta.shippingFee || 'included';
    const vat = meta.vat || 'N/A';
    const promoCode = meta.promoCode || '';
    const pettiesDiscount = meta.pettiesDiscount || '';

    if (promoCode) {
      try {
        await redis.hincrby('promo:' + promoCode, 'stock', -1);
      } catch (err) {
        console.error(`Failed to decrement stock for promo ${promoCode}:`, err);
      }
    }

    const items = safeParseItems(meta.items);
    const amount = `${payment.amount.value} ${payment.amount.currency}`;

    const date = new Date().toLocaleString('fr-FR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const itemsHtml = items.map(({ productId, quantity }) => {
      const product = PRODUCTS[productId] || { name: productId, price: 0 };
      const qty = Number(quantity) || 0;
      const lineTotal = (product.price * qty).toFixed(2);

      return `
        <tr>
          <td style="padding:10px 0;border-bottom:1px solid #f0e0ee">${escapeHtml(product.name)}</td>
          <td style="padding:10px 0;border-bottom:1px solid #f0e0ee;text-align:center">${qty}</td>
          <td style="padding:10px 0;border-bottom:1px solid #f0e0ee;text-align:right">${lineTotal} €</td>
        </tr>`;
    }).join('');

    const itemsSummary = items.map(({ productId, quantity }) => {
      const product = PRODUCTS[productId] || { name: productId };
      return `${product.name} x${quantity}`;
    }).join(', ');

    // ── Étiquette Colissimo ──
    const label = await getOrCreateLabel(id);
    const parcelNumber = label.parcelNumber || '';

    // ── Email client ──
    if (customerEmail) {
      await sendEmail({
        from: 'VetoProtec <contact@vetoprotec.fr>',
        to: [customerEmail],
        reply_to: 'contact@vetoprotec.fr',
        subject: 'Order confirmed — VetoProtec',
        html: `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
            <h2 style="color:#c084c8">Order confirmed ✅</h2>
            <p>Thank you ${escapeHtml(customerName)}, your order is confirmed.</p>

            <table style="width:100%;border-collapse:collapse">
              <tbody>${itemsHtml}</tbody>
              <tfoot>
                ${pettiesDiscount ? `<tr>
                  <td colspan="2">PetTies discount</td>
                  <td style="text-align:right;color:#166534">${escapeHtml(pettiesDiscount)}</td>
                </tr>` : ''}
                <tr>
                  <td colspan="2"><strong>Total</strong></td>
                  <td style="text-align:right">${escapeHtml(amount)}</td>
                </tr>
              </tfoot>
            </table>
            ${parcelNumber ? `<p>📦 Colissimo tracking number: <a href="${trackingUrl(parcelNumber)}">${escapeHtml(parcelNumber)}</a><br/>
            <span style="color:#6b7280;font-size:13px">Tracking becomes active once your parcel has been handed over to La Poste.</span></p>` : ''}
          </div>
        `,
      });
    }

    // ── Email admin ──
    await sendEmail({
      from: 'VetoProtec Orders <contact@vetoprotec.fr>',
      to: ['contact@vetoprotec.fr'],
      reply_to: customerEmail || 'contact@vetoprotec.fr',
      subject: `🛒 New order — ${itemsSummary}${parcelNumber ? ' — étiquette jointe' : ''}`,
      ...(label.labelPdfBase64 ? { attachments: [{ filename: `colissimo-${parcelNumber}.pdf`, content: label.labelPdfBase64 }] } : {}),
      html: `
        <div style="font-family:sans-serif;padding:24px">
          <h2>New order 🛒</h2>
          <p><strong>Customer:</strong> ${escapeHtml(customerName)}${customerType ? ` (${escapeHtml(customerType)})` : ''}</p>
          <p><strong>Email:</strong> ${escapeHtml(customerEmail)}</p>
          <p><strong>Order:</strong> ${escapeHtml(itemsSummary)}</p>
          <p><strong>Total:</strong> ${escapeHtml(amount)}</p>
          <p><strong>Shipping:</strong> ${escapeHtml(shippingFee)}</p>
          ${vat !== 'N/A' ? `<p><strong>VAT (20%):</strong> ${escapeHtml(vat)}</p>` : ''}
          ${vatRegime ? `<p><strong>Régime TVA:</strong> ${escapeHtml(vatRegime)}</p>` : ''}
          <p><strong>Billing:</strong> ${escapeHtml(billingAddress)}</p>
          <p><strong>Shipping address:</strong> ${escapeHtml(shippingAddress)}</p>
          ${taxId ? `<p><strong>Tax ID:</strong> ${escapeHtml(taxId)}</p>` : ''}
          ${pettiesDiscount ? `<p><strong>PetTies discount:</strong> ${escapeHtml(pettiesDiscount)}</p>` : ''}
          ${promoCode ? `<p><strong>Promo code:</strong> ${escapeHtml(promoCode)}</p>` : ''}
          <p><strong>Date:</strong> ${escapeHtml(date)}</p>
          ${parcelNumber
            ? `<p style="padding:10px 14px;background:#f0fdf4;border-radius:8px">📦 <strong>Étiquette Colissimo jointe</strong> — n° <a href="${trackingUrl(parcelNumber)}">${escapeHtml(parcelNumber)}</a></p>`
            : `<p style="padding:10px 14px;background:#fef9c3;border-radius:8px">⚠️ <strong>Pas d'étiquette Colissimo automatique :</strong> ${escapeHtml(label.error || 'inconnu')}</p>`}
        </div>
      `,
    });

    // ✅ marquer comme traité seulement à la fin
    processedPayments.add(id);
    try {
      await redis.set('done:' + id, '1', { ex: 60 * 60 * 24 * 90 });
      await redis.del('lock:' + id);
    } catch (err) {
      console.error('Failed to mark payment as processed in redis:', err);
    }

    console.log(`Payment ${id} processed successfully`);
    return res.status(200).end();

  } catch (err) {
    console.error('Webhook error:', err);
    await releaseLock();
    return res.status(500).end();
  }
}
