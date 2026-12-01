import test from 'node:test';
import {verifyXlsxReviewLinks} from '../tools/verify-xlsx-review-links.ts';
for(const kind of ['normal-kept','pii-removed','mixed-links','unsafe-scheme','unrelated-part'] as const) {
 test(`actual Engine XLSX review: ${kind}`,async()=>{await verifyXlsxReviewLinks(kind);});
}
