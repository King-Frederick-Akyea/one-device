// Generates the two iPhone shortcuts as unsigned .shortcut plists (signed later on a Mac: see .github/workflows/shortcuts.yml).
// They hold no key: when you add one, Shortcuts asks you to paste your private One Device link (copied by the phone app).
//
//   Send to Laptop   Share sheet: photos, videos, files, text and links go to the laptop at original quality.
//   Laptop Clipboard Control Center / Action Button: sends the phone's clipboard, or pulls the laptop's if that is newer.
//
// Usage: node scripts/shortcuts.js <outDir>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const uuid = () => crypto.randomUUID().toUpperCase();
const OBJ = '￼'; // placeholder character Shortcuts uses for an inline variable

// ---------- tiny XML plist writer ----------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plist(v, ind = '') {
  const n = ind + '\t';
  if (v === true) return `${ind}<true/>`;
  if (v === false) return `${ind}<false/>`;
  if (typeof v === 'number') return Number.isInteger(v) ? `${ind}<integer>${v}</integer>` : `${ind}<real>${v}</real>`;
  if (typeof v === 'string') return `${ind}<string>${esc(v)}</string>`;
  if (Array.isArray(v)) return v.length ? `${ind}<array>\n${v.map((x) => plist(x, n)).join('\n')}\n${ind}</array>` : `${ind}<array/>`;
  const keys = Object.keys(v);
  if (!keys.length) return `${ind}<dict/>`;
  return `${ind}<dict>\n${keys.map((k) => `${n}<key>${esc(k)}</key>\n${plist(v[k], n)}`).join('\n')}\n${ind}</dict>`;
}
const doc = (root) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plist(root)}\n</plist>\n`;

// ---------- value helpers ----------
const out = (uuid, name) => ({ OutputUUID: uuid, OutputName: name, Type: 'ActionOutput' });
const repeatItem = (prop) => ({ Type: 'Variable', VariableName: 'Repeat Item', ...(prop ? { Aggrandizements: [{ Type: 'WFPropertyVariableAggrandizement', PropertyName: prop }] } : {}) });
const attach = (value) => ({ Value: value, WFSerializationType: 'WFTextTokenAttachment' });
// Text with inline variables: parts are strings or variable objects.
function tokens(...parts) {
  let string = '';
  const attachmentsByRange = {};
  for (const p of parts) {
    if (typeof p === 'string') { string += p; continue; }
    attachmentsByRange[`{${string.length}, 1}`] = p;
    string += OBJ;
  }
  return { Value: { string, attachmentsByRange }, WFSerializationType: 'WFTextTokenString' };
}
const headers = (pairs) => ({
  Value: { WFDictionaryFieldValueItems: pairs.map(([k, v]) => ({ WFItemType: 0, WFKey: tokens(k), WFValue: v })) },
  WFSerializationType: 'WFDictionaryFieldValue',
});
const action = (id, params) => ({ WFWorkflowActionIdentifier: id, WFWorkflowActionParameters: params });

function shortcut({ actions, share, color, glyph }) {
  return {
    WFWorkflowClientVersion: '2607.0.2',
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: '900',
    WFWorkflowIcon: { WFWorkflowIconStartColor: color, WFWorkflowIconGlyphNumber: glyph },
    WFWorkflowTypes: share ? ['ActionExtension'] : [],
    WFWorkflowInputContentItemClasses: share
      ? ['WFImageContentItem', 'WFAVAssetContentItem', 'WFPhotoMediaContentItem', 'WFGenericFileContentItem', 'WFPDFContentItem', 'WFStringContentItem', 'WFURLContentItem', 'WFRichTextContentItem']
      : [],
    WFWorkflowHasShortcutInputVariables: !!share,
    WFWorkflowOutputContentItemClasses: [],
    WFWorkflowHasOutputFallback: false,
    WFQuickActionSurfaces: [],
    // Asked once, when the shortcut is added: fills the Text action at index 0.
    WFWorkflowImportQuestions: [{
      ActionIndex: 0, Category: 'Parameter', ParameterKey: 'WFTextActionText', DefaultValue: '',
      Text: 'Paste your One Device link. The One Device app on this iPhone copied it for you: tap and hold, then Paste.',
    }],
    WFWorkflowActions: actions,
  };
}

// ---------- Send to Laptop (Share sheet) ----------
function sendToLaptop() {
  const link = uuid(), loop = uuid();
  return shortcut({
    share: true, color: 4251333119 /* orange */, glyph: 61440,
    actions: [
      action('is.workflow.actions.gettext', { UUID: link, WFTextActionText: '' }),
      action('is.workflow.actions.repeat.each', { GroupingIdentifier: loop, WFControlFlowMode: 0, WFInput: attach({ Type: 'ExtensionInput' }) }),
      action('is.workflow.actions.downloadurl', {
        UUID: uuid(),
        WFURL: tokens(out(link, 'Text'), '&do=send'),
        WFHTTPMethod: 'POST',
        WFHTTPBodyType: 'File',
        WFRequestVariable: attach(repeatItem()),
        WFHTTPHeaders: headers([['x-name-hint', tokens(repeatItem('Name'), '.', repeatItem('File Extension'))]]),
        ShowHeaders: true,
      }),
      action('is.workflow.actions.repeat.each', { GroupingIdentifier: loop, WFControlFlowMode: 2, UUID: uuid() }),
      action('is.workflow.actions.notification', { UUID: uuid(), WFNotificationActionTitle: 'One Device', WFNotificationActionBody: 'Sent to your laptop', WFNotificationActionSound: false }),
    ],
  });
}

// ---------- Laptop Clipboard (Control Center / Action Button) ----------
function laptopClipboard() {
  const link = uuid(), clip = uuid(), req = uuid(), act = uuid(), txt = uuid(), msg = uuid(), cond = uuid();
  return shortcut({
    share: false, color: 4251333119, glyph: 61522,
    actions: [
      action('is.workflow.actions.gettext', { UUID: link, WFTextActionText: '' }),
      action('is.workflow.actions.getclipboard', { UUID: clip }),
      action('is.workflow.actions.downloadurl', {
        UUID: req,
        WFURL: tokens(out(link, 'Text'), '&do=clip'),
        WFHTTPMethod: 'POST',
        WFHTTPBodyType: 'File',
        WFRequestVariable: attach(out(clip, 'Clipboard')),
      }),
      // The laptop answers {action, text, message}: "received" means its clipboard is newer, so copy it here.
      action('is.workflow.actions.getvalueforkey', { UUID: act, WFInput: attach(out(req, 'Contents of URL')), WFDictionaryKey: 'action' }),
      action('is.workflow.actions.conditional', {
        GroupingIdentifier: cond, WFControlFlowMode: 0, WFCondition: 4, WFConditionalActionString: 'received',
        WFInput: { Type: 'Variable', Variable: attach(out(act, 'Dictionary Value')) },
      }),
      action('is.workflow.actions.getvalueforkey', { UUID: txt, WFInput: attach(out(req, 'Contents of URL')), WFDictionaryKey: 'text' }),
      action('is.workflow.actions.setclipboard', { UUID: uuid(), WFInput: attach(out(txt, 'Dictionary Value')) }),
      action('is.workflow.actions.conditional', { GroupingIdentifier: cond, WFControlFlowMode: 2, UUID: uuid() }),
      action('is.workflow.actions.getvalueforkey', { UUID: msg, WFInput: attach(out(req, 'Contents of URL')), WFDictionaryKey: 'message' }),
      action('is.workflow.actions.notification', { UUID: uuid(), WFNotificationActionTitle: 'One Device', WFNotificationActionBody: tokens(out(msg, 'Dictionary Value')), WFNotificationActionSound: false }),
    ],
  });
}

if (require.main === module) {
  const dir = process.argv[2] || path.join(__dirname, '..', 'build', 'shortcuts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Send to Laptop.shortcut'), doc(sendToLaptop()));
  fs.writeFileSync(path.join(dir, 'Laptop Clipboard.shortcut'), doc(laptopClipboard()));
  console.log('wrote', fs.readdirSync(dir).join(', '));
}
module.exports = { sendToLaptop, laptopClipboard, doc };
