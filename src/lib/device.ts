const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
export const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
export const isMobile = isIOS || /Android|Mobile/.test(ua)
export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

/** Explicit limits; exceeding one produces a message, never a silent downscale. */
export const LIMITS = {
  fileBytes: (isMobile ? 60 : 150) * 1048576,
  sourcePixels: (isMobile ? 50 : 100) * 1e6,
  exportPixels: (isMobile ? 50 : 140) * 1e6,
  side: 20000,
  previewPixels: (isMobile ? 2.2 : 6) * 1e6,
  historyBytes: (isMobile ? 40 : 160) * 1048576,
}
export const mp = (w: number, h: number) => ((w * h) / 1e6).toFixed(1) + ' MP'
export const bytes = (n: number) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(n < 10485760 ? 2 : 1) + ' MB')
