import { ComboImageError, GEMINI_IMAGE_MODEL, fetchSourceImage } from './combo-image';

/** The stored, owner-checked image is the only visual source for an edit. */
export async function editGeneratedImage(
  url: string,
  instruction: string,
  kind: 'COMBO' | 'BANNER'
) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ComboImageError('NOT_CONFIGURED', 'Image generation is not configured');
  const source = await fetchSourceImage(url);
  if (!source)
    throw new ComboImageError('NO_SOURCE_IMAGES', 'The selected image could not be loaded');
  let response: Response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        signal: AbortSignal.timeout(55_000),
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    'Edit the attached photograph. It is the exact base image, not a style reference. Change ONLY what the user requests. Preserve every other detail: subjects, food, tableware, composition, framing, lighting, colours and background. Do not create a new scene. Return the edited photograph. User request: ' +
                    instruction,
                },
                { inline_data: { mime_type: source.mimeType, data: source.data } },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: { aspectRatio: kind === 'COMBO' ? '1:1' : '16:9' },
          },
        }),
      }
    );
  } catch {
    throw new ComboImageError('UPSTREAM_FAILED', 'Image edit request failed');
  }
  if (!response.ok)
    throw new ComboImageError('UPSTREAM_FAILED', `Image edit returned ${response.status}`);
  const json = await response.json();
  for (const candidate of json.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const data = part.inlineData ?? part.inline_data;
      if (data?.data)
        return {
          data: Buffer.from(data.data, 'base64'),
          mimeType: data.mimeType ?? data.mime_type ?? 'image/png',
        };
    }
  }
  throw new ComboImageError('NO_IMAGE_RETURNED', 'The edit returned no image');
}
