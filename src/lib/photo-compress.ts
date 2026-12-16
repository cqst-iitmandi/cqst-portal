/**
 * Shrink a selected photograph in the browser before it is sent to a Server
 * Action.
 *
 * The onboarding form states a 2 MB policy, but a 2 MB multipart request can
 * still exceed a reverse proxy or Server Action body limit (413 "Request Entity
 * Too Large"). Re-encoding to a bounded JPEG keeps the upload comfortably
 * below those transport limits while preserving the 2 MB acceptance policy.
 */

const SKIP_BELOW_BYTES = 400 * 1024
const TARGET_BYTES = 900 * 1024
const MAX_DIMENSION = 1280
const START_QUALITY = 0.86
const MIN_QUALITY = 0.5
const QUALITY_STEP = 0.1

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not decode the photograph.'))
    }
    image.src = url
  })
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/**
 * Returns a JPEG copy of the photo no larger than needed, or the original file
 * when decoding/encoding is unavailable or produces nothing smaller.
 */
export async function compressPhoto(file: File): Promise<File> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return file
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') return file
  if (file.size <= SKIP_BELOW_BYTES) return file

  try {
    const image = await loadImage(file)
    const sourceWidth = image.naturalWidth || image.width
    const sourceHeight = image.naturalHeight || image.height
    if (sourceWidth <= 0 || sourceHeight <= 0) return file

    const scale = Math.min(1, MAX_DIMENSION / Math.max(sourceWidth, sourceHeight))
    const width = Math.max(1, Math.round(sourceWidth * scale))
    const height = Math.max(1, Math.round(sourceHeight * scale))

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return file

    // White matte: transparent PNG pixels would otherwise turn black as JPEG.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)

    let quality = START_QUALITY
    let blob: Blob | null = null
    while (quality >= MIN_QUALITY - 0.001) {
      blob = await encode(canvas, quality)
      if (blob && blob.size <= TARGET_BYTES) break
      quality -= QUALITY_STEP
    }

    if (!blob || blob.size >= file.size) return file

    const base = file.name.replace(/\.[^.]+$/, '') || 'photo'
    return new File([blob], `${base}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    })
  } catch {
    // Older WebViews can fail to decode; the Server Action still validates the
    // original file and returns its own readable error.
    return file
  }
}
