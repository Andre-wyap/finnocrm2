const MY_MOBILE = /^601\d{8,9}$/

/** A Malaysian mobile however it was typed (012…, +60 12…, 60 012…, 12…), or null. */
function malaysianMobile(digits: string): string | null {
  // Order matters: "60 012…" must lose the 60 and then the 0.
  const local = digits.replace(/^60/, '').replace(/^0/, '')
  const normalised = `60${local}`
  return MY_MOBILE.test(normalised) ? normalised : null
}

export function normalizeWhatsAppNumber(input: string): string | null {
  const digits = input.trim().replace(/\D/g, '')
  if (!digits) return null
  return malaysianMobile(digits) ?? (digits.startsWith('0') ? `60${digits.slice(1)}` : digits)
}

export function whatsappChatUrl(input: string): string | null {
  const number = normalizeWhatsAppNumber(input)
  return number ? `https://wa.me/${number}` : null
}
