const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const DB_PATH = path.join(ROOT_DIR, 'database', 'mcqs.json');
const ONEDRIVE_DB_PATH = 'C:/Users/taibu/OneDrive/Desktop/Antygravity project/ict-easy-learning/database/mcqs.json';

function getChapterCode(ch) {
  const s = String(ch || '');
  if (s.includes('3 (১ম') || s.includes('সংখ্যা পদ্ধতি')) return 'ch3_1';
  if (s.includes('3 (২য়') || s.includes('ডিজিটাল ডিভাইস')) return 'ch3_2';
  if (s.includes('Chapter 1') || s.includes('১ম')) return 'ch1';
  if (s.includes('Chapter 2') || s.includes('২য়')) return 'ch2';
  if (s.includes('Chapter 4') || s.includes('৪র্থ') || s.includes('HTML')) return 'ch4';
  if (s.includes('Chapter 5') || s.includes('৫ম') || s.includes('প্রোগ্রামিং')) return 'ch5';
  if (s.includes('Chapter 6') || s.includes('৬ষ্ঠ') || s.includes('ডেটাবেজ')) return 'ch6';
  return 'chx';
}

function getExplicitRangeCount(qText) {
  const m3 = qText.match(/([০-৯\d]+)\s*,\s*([০-৯\d]+)\s*(?:ও|এবং)\s*([০-৯\d]+)\s*(?:নং|নম্বর|টি)?\s*প্রশ্নের/);
  if (m3) return 3;
  const m2 = qText.match(/([০-৯\d]+)\s*(?:ও|এবং|-|–)\s*([০-৯\d]+)\s*(?:নং|নম্বর|টি)?\s*প্রশ্নের/);
  if (m2) {
    const toEn = s => parseInt(String(s).replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)), 10);
    const a = toEn(m2[1]);
    const b = toEn(m2[2]);
    if (!isNaN(a) && !isNaN(b) && b >= a && (b - a) <= 5) {
      return (b - a + 1);
    }
    return 2;
  }
  if (/দুটি\s*প্রশ্নের|২টি\s*প্রশ্নের|উভয়\s*প্রশ্নের/.test(qText)) return 2;
  if (/তিনটি\s*প্রশ্নের|৩টি\s*প্রশ্নের/.test(qText)) return 3;
  return 0;
}

const stemIntroRegex = /(নিচের\s*(উদ্দীপক|তথ্য|টেবিল|চিত্র|ছক|অনুচ্ছেদ|প্রোগ্রাম|কোড|সারণি|দৃশ্যকল্প|লজিক|বর্তনী|অংশ|বর্ণনা|গ্রাফ|নকশা|সমীকরণ)|উদ্দীপকটি\s*(পড়|পড়ে|পড়|লক্ষ্য|দেখ)|সত্যক\s*সারণিটি\s*দেখে|^\[উদ্দীপক:)/;
const followUpStrongRegex = /(উদ্দীপক|উদ্দিপক|উক্ত\s*(উদ্দীপক|প্রযুক্তি|ডিভাইস|টপোলজি|নেটওয়ার্ক|প্রোগ্রাম|কোড|সারণি|টেবিল|চিত্র|গেট|গেইট|ব্যবস্থা|পদ্ধতি|তথ্য|মাধ্যম|ট্যাগ|লিস্ট|ফাংশন|লুপ)|উপরের\s*(উদ্দীপক|টেবিল|চিত্র|ছক|প্রোগ্রাম|কোড|সারণি|তথ্য|বর্তনী|লজিক|লিস্ট)|উপরোক্ত\s*(যুক্তি|বর্তনী|উদ্দীপক|টেবিল|চিত্র|প্রোগ্রাম|কোড)|প্রদত্ত\s*(উদ্দীপক|টেবিল|চিত্র|ছক|প্রোগ্রাম|কোড|সারণি|তথ্য|বর্তনী|লজিক)|টেবিলটি|প্রোগ্রামটি|কোডটি|সার্কিটটি|লজিক\s*গেইটটি|বর্তনীটি)/;

function isSameStemHeader(aText, bText) {
  const a = (aText || '').trim();
  const b = (bText || '').trim();
  if (a.length < 45 || b.length < 45) return false;
  if (!(stemIntroRegex.test(a) || getExplicitRangeCount(a) > 0)) return false;
  return a.slice(0, 45) === b.slice(0, 45);
}

function extractStemForContext(starterText) {
  if (!starterText) return '';
  let text = String(starterText).trim();
  // Remove the leading instruction line like "নিচের উদ্দীপকটি পড় এবং ৫ ও ৬ নং প্রশ্নের উত্তর দাও:"
  text = text.replace(/^.*?(?:প্রশ্নের\s*উত্তর\s*দাও|উত্তর\s*দাও|লক্ষ্য\s*কর|লক্ষ\s*কর)\s*[:ঃ-]?\s*\n?/i, '').trim();
  // Remove trailing sub-question lines if there are multiple lines and the last part ends with ? or – or -
  const lines = text.split('\n').map(l => l.trimEnd());
  if (lines.length >= 2) {
    // Drop trailing roman numeral options if accidentally inside question text, and final question line
    let cutIdx = lines.length;
    for (let k = lines.length - 1; k >= 1; k--) {
      const line = lines[k].trim();
      if (!line) {
        cutIdx = k;
        continue;
      }
      if (/^(?:i+|ii|iii|iv|নিচের\s*কোনটি)\b/i.test(line)) {
        cutIdx = k;
        continue;
      }
      if (/[?？](?:\s*\[[^\]]*\])?\s*$|[—–-](?:\s*\[[^\]]*\])?\s*$|কোনটি\s*(?:\[[^\]]*\])?\s*$/.test(line) || /^(?:উদ্দীপক|উক্ত|উপরের|ক\.|খ\.)/.test(line)) {
        cutIdx = k;
        break;
      }
      break;
    }
    const stemPart = lines.slice(0, cutIdx).join('\n').trim();
    if (stemPart.length >= 12) {
      return 'উদ্দীপক: ' + stemPart;
    }
  }
  return '';
}

function run() {
  const dryRun = process.argv.includes('--dry-run');
  const mcqs = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));

  // Clear previous uddipokGroup/uddipokOrder/context fields so re-runs are idempotent
  for (const m of mcqs) {
    delete m.uddipokGroup;
    delete m.uddipokOrder;
    delete m.context_stem;
    delete m.context_image;
  }

  const byChapter = {};
  for (const q of mcqs) {
    const ch = q.chapter || 'Unknown';
    if (!byChapter[ch]) byChapter[ch] = [];
    byChapter[ch].push(q);
  }
  for (const ch of Object.keys(byChapter)) {
    byChapter[ch].sort((a, b) => {
      const sa = (Number(a.serialNo) > 0) ? Number(a.serialNo) : 999999;
      const sb = (Number(b.serialNo) > 0) ? Number(b.serialNo) : 999999;
      if (sa !== sb) return sa - sb;
      return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    });
  }

  let totalGroups = 0;
  let totalGroupedQuestions = 0;
  const chSummary = {};

  for (const ch of Object.keys(byChapter)) {
    const arr = byChapter[ch];
    const chCode = getChapterCode(ch);
    let chGroupSeq = 0;
    let i = 0;

    while (i < arr.length) {
      const curr = arr[i];
      const qText = (curr.question || '').trim();
      const rangeCount = getExplicitRangeCount(qText);
      const isStarter = stemIntroRegex.test(qText) || rangeCount > 0 || (curr.image && /নিচের|উপরের\s*চিত্র/.test(qText) && !followUpStrongRegex.test(qText));

      if (isStarter) {
        const members = [curr];
        let j = i + 1;

        if (rangeCount >= 2) {
          while (j < arr.length && members.length < rangeCount) {
            const next = arr[j];
            const nt = (next.question || '').trim();
            // Do not cross upload-batch collision if next doesn't explicitly reference uddipok
            const sameBatch = String(curr._id || '').slice(0, 14) === String(next._id || '').slice(0, 14);
            if (!sameBatch && !followUpStrongRegex.test(nt)) {
              break;
            }
            // Allow if identical stem header is repeated, otherwise stop at a new distinct starter
            if (!isSameStemHeader(qText, nt) && (stemIntroRegex.test(nt) || getExplicitRangeCount(nt) > 0)) {
              break;
            }
            members.push(next);
            j++;
          }
          while (j < arr.length) {
            const next = arr[j];
            const nt = (next.question || '').trim();
            if (!isSameStemHeader(qText, nt) && (stemIntroRegex.test(nt) || getExplicitRangeCount(nt) > 0)) break;
            if (followUpStrongRegex.test(nt) || isSameStemHeader(qText, nt)) {
              members.push(next);
              j++;
            } else {
              break;
            }
          }
        } else {
          while (j < arr.length) {
            const next = arr[j];
            const nt = (next.question || '').trim();
            if (isSameStemHeader(qText, nt)) {
              members.push(next);
              j++;
              continue;
            }
            if (stemIntroRegex.test(nt) || getExplicitRangeCount(nt) > 0) break;
            if (followUpStrongRegex.test(nt)) {
              members.push(next);
              j++;
            } else {
              break;
            }
          }
        }

        if (members.length >= 2) {
          chGroupSeq++;
          totalGroups++;
          totalGroupedQuestions += members.length;
          const groupId = `grp_${chCode}_${String(chGroupSeq).padStart(3, '0')}`;
          const extractedStem = extractStemForContext(members[0].question);
          const starterImg = (members[0].image || '').trim();

          members.forEach((m, idx) => {
            m.uddipokGroup = groupId;
            m.uddipokOrder = idx + 1;
            if (idx > 0) {
              const mt = (m.question || '').trim();
              const alreadyHasOwnStem = isSameStemHeader(qText, mt) || mt.includes('[উদ্দীপক:');
              if (!alreadyHasOwnStem && extractedStem) {
                m.context_stem = extractedStem;
              }
              if (starterImg && !(m.image || '').trim()) {
                m.context_image = starterImg;
              }
            }
          });
        }
        i = j;
      } else if (
        // Handle broken-starter consecutive pairs like Ch5 serial 166-167 or Ch3p2 serial 52-53
        i + 1 < arr.length &&
        !curr.image &&
        followUpStrongRegex.test(qText) &&
        !qText.includes('[উদ্দীপক:') &&
        followUpStrongRegex.test((arr[i + 1].question || '').trim()) &&
        !(arr[i + 1].question || '').includes('নিচের')
      ) {
        chGroupSeq++;
        totalGroups++;
        const members = [curr, arr[i + 1]];
        totalGroupedQuestions += members.length;
        const groupId = `grp_${chCode}_${String(chGroupSeq).padStart(3, '0')}`;
        members.forEach((m, idx) => {
          m.uddipokGroup = groupId;
          m.uddipokOrder = idx + 1;
        });
        i += 2;
      } else {
        i++;
      }
    }

    chSummary[ch] = { groups: chGroupSeq };
  }

  console.log(`Total MCQs: ${mcqs.length}`);
  console.log(`Total Uddipok Groups tagged: ${totalGroups} (${totalGroupedQuestions} MCQs)`);
  console.log('Per chapter:', chSummary);

  // Print 3 sample groups with context_stem
  const sampleGroup = mcqs.filter(m => m.uddipokGroup === 'grp_ch1_001' || m.uddipokGroup === 'grp_ch5_001');
  console.log('Sample tagged MCQs:', JSON.stringify(sampleGroup.map(m => ({
    _id: m._id,
    serialNo: m.serialNo,
    uddipokGroup: m.uddipokGroup,
    uddipokOrder: m.uddipokOrder,
    context_stem: m.context_stem || '',
    context_image: m.context_image || '',
    question: (m.question || '').slice(0, 120)
  })), null, 2));

  if (!dryRun) {
    const outStr = JSON.stringify(mcqs, null, 2);
    fs.writeFileSync(DB_PATH, outStr, 'utf8');
    console.log(`Saved ${DB_PATH}`);
    if (fs.existsSync(path.dirname(ONEDRIVE_DB_PATH))) {
      fs.writeFileSync(ONEDRIVE_DB_PATH, outStr, 'utf8');
      console.log(`Synced to ${ONEDRIVE_DB_PATH}`);
    }
  } else {
    console.log('(Dry run — no files written)');
  }
}

run();
