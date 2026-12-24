import { avatarLimit, RosterError } from './contracts.js'

const maxPixels = 16_000_000
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
let decoding = 0

export async function cropAvatar(bytes) {
  if (bytes.length > avatarLimit) throw new RosterError(413, '头像不得超过 2 MB')
  const png = bytes.subarray(0, 8).equals(pngSignature)
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (!png && !jpeg) throw new RosterError(415, '请选择 PNG 或 JPG 图片')
  if (decoding >= 2) throw new RosterError(429, '正在处理其他头像，请稍后重试')
  decoding++
  try {
    const { default: sharp } = await import('sharp')
    const image = sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning', sequentialRead: true })
    try {
      const meta = await image.metadata()
      if (meta.format !== (png ? 'png' : 'jpeg') || (meta.pages ?? 1) > 1 ||
        !meta.width || !meta.height || meta.width * meta.height > maxPixels ||
        Math.max(meta.width, meta.height) > 8192) {
        throw new Error('unsupported image')
      }
      return await image.rotate().resize(384, 384, { fit: 'cover', position: 'centre' }).png().toBuffer()
    } catch {
      throw new RosterError(422, '无法解码图片，或图片尺寸超出限制')
    }
  } finally {
    decoding--
  }
}
