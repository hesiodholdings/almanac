// Project XML: the published XML Data Interchange schema (docs/MSPDI.md).
export {
  child, decodeText, elements, escapeText, formatXml, itemsOf, parseXml, rootOf, textOf, valueOf,
  type XmlDoc, type XmlElement, type XmlNode,
} from "./xml";
export {
  readMspdi, currencyToCents, decimalToWhole, durationHours, mspdiDay, mspdiFinishDay, statusDay, workingHours,
  ID_ALIAS, OUTLINE_CODE_FIELDS, READ_ELEMENTS, TEXT_FIELDS,
  type MspdiIssue, type MspdiKeys, type MspdiReadResult,
} from "./read";
export {
  writeMspdi, centsToCurrency, dayFinish, dayStart, daySpans, formatDuration, formatNumber, NEW_FILE, ORDER,
  type MspdiWriteOptions, type MspdiWriteResult,
} from "./write";
