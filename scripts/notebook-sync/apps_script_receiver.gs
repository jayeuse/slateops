/**
 * SlateOps notebook sync receiver (Google Apps Script web app).
 *
 * Paste this file into a new Apps Script project, set two Script Properties
 * (Project Settings > Script properties), and deploy it as a web app:
 *   SYNC_SECRET       a long random string; the same value as the GDRIVE_SYNC_SECRET secret
 *   ALLOWED_DOC_IDS   comma-separated Google Doc IDs this script may overwrite
 *
 * Also add the Google Docs API under Services (+ next to "Services"): the write below
 * uses it, because DocumentApp's setText takes minutes on a 700k-character body and
 * hits the 6-minute script limit.
 *
 * Deploy: Execute as "Me", who has access "Anyone". The secret and the Doc ID allowlist
 * guard the endpoint. Nothing in this file is a secret or an ID.
 *
 * Request:  POST JSON { secret, docId, content }
 * Response: JSON { ok: true, docId, charsWritten, updatedAt } or { ok: false, error }
 */

// A Google Doc holds about 1.02M characters. Refuse anything near that limit.
var MAX_CONTENT_CHARS = 1000000;
var LOCK_WAIT_MS = 30000;

function doPost(e) {
  var lock = null;
  try {
    var payload = parsePayload_(e);
    if (!payload) {
      return reply_({ ok: false, error: 'bad_request' });
    }

    var props = PropertiesService.getScriptProperties();
    var expected = props.getProperty('SYNC_SECRET') || '';
    if (!expected || !safeEquals_(String(payload.secret || ''), expected)) {
      return reply_({ ok: false, error: 'unauthorized' });
    }

    var allowed = (props.getProperty('ALLOWED_DOC_IDS') || '')
      .split(',')
      .map(function (id) { return id.trim(); })
      .filter(function (id) { return id.length > 0; });
    var docId = typeof payload.docId === 'string' ? payload.docId.trim() : '';
    if (!docId || allowed.indexOf(docId) === -1) {
      return reply_({ ok: false, error: 'doc_not_allowed' });
    }

    if (typeof payload.content !== 'string' || payload.content.length === 0) {
      return reply_({ ok: false, error: 'empty_content' });
    }
    if (payload.content.length > MAX_CONTENT_CHARS) {
      return reply_({ ok: false, error: 'content_too_large' });
    }

    // One writer at a time, so two overlapping runs cannot interleave one document.
    lock = LockService.getScriptLock();
    if (!lock.tryLock(LOCK_WAIT_MS)) {
      return reply_({ ok: false, error: 'busy' });
    }

    writeDoc_(docId, payload.content);

    return reply_({
      ok: true,
      docId: docId,
      charsWritten: payload.content.length,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    // Return a fixed error. Do not echo the message: it can name a document.
    console.error('sync failed: ' + (error && error.name ? error.name : 'unknown'));
    return reply_({ ok: false, error: 'update_failed' });
  } finally {
    if (lock && lock.hasLock()) {
      lock.releaseLock();
    }
  }
}

// Replace the whole body in one batch: delete what is there, then insert the new text.
function writeDoc_(docId, text) {
  var doc = Docs.Documents.get(docId, { fields: 'body/content/endIndex' });
  var content = doc.body.content;
  var endIndex = content[content.length - 1].endIndex;
  var requests = [];
  // Index 1 is the start of the body; the last character is the paragraph end, which stays.
  if (endIndex > 2) {
    requests.push({
      deleteContentRange: { range: { startIndex: 1, endIndex: endIndex - 1 } },
    });
  }
  requests.push({ insertText: { location: { index: 1 }, text: text } });
  Docs.Documents.batchUpdate({ requests: requests }, docId);
}

function parsePayload_(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return null;
  }
  try {
    var value = JSON.parse(e.postData.contents);
    return value && typeof value === 'object' ? value : null;
  } catch (error) {
    return null;
  }
}

// Compare without stopping at the first different character.
function safeEquals_(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function reply_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(
    ContentService.MimeType.JSON
  );
}
