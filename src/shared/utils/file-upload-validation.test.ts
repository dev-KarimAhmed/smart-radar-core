import assert from 'node:assert/strict';
import {
  detectMimeFromMagicBytes,
  validateUploadBuffer,
} from './file-upload-validation';
import { validateSafeImageInput } from '@/server/services/captain-ads/captain-ads-validator';

// 1. Genuine PNG & JPEG & PDF magic bytes pass
const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const validPdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

assert.equal(detectMimeFromMagicBytes(validPng), 'image/png');
assert.equal(detectMimeFromMagicBytes(validJpeg), 'image/jpeg');
assert.equal(detectMimeFromMagicBytes(validPdf), 'application/pdf');
assert.equal(validateUploadBuffer(validPng, 'image', 'image/png').ok, true);
assert.equal(validateUploadBuffer(validPdf, 'image', 'application/pdf').ok, false);
assert.equal(validateUploadBuffer(validPdf, 'image_or_pdf', 'application/pdf').ok, true);

// 2. Spoofed non-image / script / SVG / HTML payloads must be rejected
const scriptPayload = Buffer.from('#' + '!/bin/sh\necho simulated-disallowed-script');
const htmlPayload = Buffer.from('<' + 'html><body>not an image</body></html>');
const svgPayload = Buffer.from('<' + 'svg xmlns="http://www.w3.org/2000/svg"></svg>');

assert.equal(validateUploadBuffer(scriptPayload, 'image_or_pdf').ok, false);
assert.equal(validateUploadBuffer(htmlPayload, 'image_or_pdf').ok, false);
assert.equal(validateUploadBuffer(svgPayload, 'image').ok, false);

// 3. Server captain-ads validator rejects spoofed data:image/png base64 payloads
const fakePngDataUrl = `data:image/png;base64,${scriptPayload.toString('base64')}`;
assert.equal(validateSafeImageInput(fakePngDataUrl).ok, false);

const realPngDataUrl = `data:image/png;base64,${Buffer.from(validPng).toString('base64')}`;
assert.equal(validateSafeImageInput(realPngDataUrl).ok, true);

// 4. Rejects executable/HTML/SVG URLs in captain-ads
assert.equal(validateSafeImageInput('https://evil.example/payload.sh').ok, false);
assert.equal(validateSafeImageInput('https://evil.example/vector.svg').ok, false);
assert.equal(validateSafeImageInput('https://cdn.example/ad-banner.webp').ok, true);

console.log('File upload magic-byte & anti-script validation tests passed!');
