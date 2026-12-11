// Which sales channel an order came from (Shopify, Flipkart, Amazon, Meesho, Myntra...).
// Uses what we know in this order: the sheet it was imported from, the channel KwikShip reports, then the Order ID shape.
const KNOWN = [['flipkart', 'Flipkart'], ['shopify', 'Shopify'], ['amazon', 'Amazon'], ['meesho', 'Meesho'], ['myntra', 'Myntra'], ['nykaa', 'Nykaa'], ['blinkit', 'Blinkit'], ['zepto', 'Zepto']];

export function detectChannel({ source, channel, order_id } = {}) {
  if (source === 'flipkart') return 'Flipkart';
  const c = String(channel || '').toLowerCase();
  for (const [key, label] of KNOWN) if (c.includes(key)) return label;
  const id = String(order_id || '').trim();
  if (/^\d{3}-\d{7}-\d{7}$/.test(id)) return 'Amazon';        // Amazon order numbers look like 402-1234567-1234567
  if (id.startsWith('#')) return 'Shopify';                    // Shopify order numbers start with #
  return 'Other';
}
