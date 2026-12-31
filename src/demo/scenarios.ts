/** Made-up customers and RFQs for the demo workspace. Dates are relative to the day it is created. */

export const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const longDate = (offset: number) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(new Date(Date.now() + offset * 86_400_000));

export interface Scenario {
  company: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
  text: string;
  /** What a careful person confirms: how to recognise the item the AI read, and the product it stands for. */
  items: { find: RegExp; sku: string; quantity: number; discount?: number }[];
  receivedDaysAgo: number;
  owner: "owner" | "rep" | null;
  priority: "low" | "normal" | "high" | "urgent";
  dueInDays: number | null;
  /** How far it got. Each stage includes the ones a real RFQ goes through before it. */
  stage: "new" | "asked" | "confirmed" | "draft" | "pending_approval" | "sent" | "won" | "lost";
  followUp?: { title: string; dueInDays: number };
  note?: { kind: "note" | "call" | "meeting" | "message"; body: string };
  lostReason?: string;
}

const mail = (s: { from: string; email: string; subject: string; body: string }) =>
  `From: ${s.from} <${s.email}>\nSubject: ${s.subject}\n\n${s.body}`;

export const SCENARIOS: Scenario[] = [
  {
    company: "Brightwater Pumps Pvt Ltd", contact: "Anita Desai", email: "anita.desai@brightwater-pumps.example", phone: "+91 98220 55014",
    address: "Plot 7, Ambad MIDC, Nashik 422010",
    text: mail({
      from: "Anita Desai", email: "anita.desai@brightwater-pumps.example", subject: "RFQ BW-1019",
      body: `Hello,\n\nPlease quote:\n1. Ball valve 2 inch SS316, code BV-200-SS - 60 pcs\n2. Check valve 2 inch SS316, code CV-200-SS - 25 pcs\n3. Spiral wound gasket 2 inch class 150 - 200 pcs\n\nCurrency INR. Delivery by ${longDate(25)} to Plot 7, Ambad MIDC, Nashik 422010. Payment Net 30.\n\nRegards,\nAnita Desai\nBrightwater Pumps Pvt Ltd\n+91 98220 55014`,
    }),
    items: [
      { find: /ball valve/i, sku: "BV-200-SS", quantity: 60, discount: 5 },
      { find: /check valve/i, sku: "CV-200-SS", quantity: 25 },
      { find: /gasket/i, sku: "SWG-200-150", quantity: 200 },
    ],
    receivedDaysAgo: 18, owner: "owner", priority: "high", dueInDays: -10, stage: "won",
    note: { kind: "call", body: "Anita confirmed the order by phone. Purchase order to follow." },
  },
  {
    company: "Sahyadri Electricals", contact: "Vikram Joshi", email: "vikram@sahyadri-electricals.example", phone: "+91 98900 55021",
    address: "Shop 12, Laxmi Road, Pune 411030",
    text: mail({
      from: "Vikram Joshi", email: "vikram@sahyadri-electricals.example", subject: "Enquiry SE/447 - site material",
      body: `Dear team,\n\nKindly quote in INR for:\n- FRLS house wire 2.5 sq mm red, 90 m coil (FRLS-25-R): 40 coils\n- MCB 32A single pole C curve (MCB-C32-1P): 120 pcs\n- Cat6 UTP cable 305 m box: 6 boxes\n\nDeliver to our Pune shop, Laxmi Road, by ${longDate(14)}. Payment 50% advance.\n\nVikram Joshi\nSahyadri Electricals\n+91 98900 55021`,
    }),
    items: [
      { find: /wire/i, sku: "FRLS-25-R", quantity: 40 },
      { find: /mcb/i, sku: "MCB-C32-1P", quantity: 120, discount: 4 },
      { find: /cat ?6/i, sku: "CAT6-305", quantity: 6 },
    ],
    receivedDaysAgo: 9, owner: "rep", priority: "normal", dueInDays: null, stage: "sent",
    followUp: { title: "Ask Vikram if the quote is approved", dueInDays: -1 },
    note: { kind: "message", body: "Vikram: received the quotation, checking with the site engineer." },
  },
  {
    company: "Konkan Fabricators LLP", contact: "Meera Naik", email: "purchase@konkanfab.example", phone: "+91 98670 55033",
    address: "Gala 4, Taloja MIDC, Navi Mumbai 410208",
    text: mail({
      from: "Meera Naik", email: "purchase@konkanfab.example", subject: "RFQ KF-2208 structural steel",
      body: `Hi,\n\nNeed your best price in INR for our warehouse job:\n1) MS angle 50 x 50 x 6 mm - 4500 kg\n2) MS channel 100 x 50 mm (ISMC 100) - 6000 kg\n3) Welding electrode E7018 3.2 mm, 5 kg packets - 60 packs\n\nDelivery to Gala 4, Taloja MIDC, Navi Mumbai by ${longDate(21)}. Terms: Net 45.\n\nMeera Naik\nKonkan Fabricators LLP\n+91 98670 55033`,
    }),
    items: [
      { find: /angle/i, sku: "MS-ANG-50-6", quantity: 4500, discount: 12 },
      { find: /channel/i, sku: "MS-CH-100", quantity: 6000, discount: 12 },
      { find: /electrode/i, sku: "WR-7018-32", quantity: 60 },
    ],
    receivedDaysAgo: 5, owner: "rep", priority: "urgent", dueInDays: 0, stage: "pending_approval",
    followUp: { title: "Call Meera once the discount is approved", dueInDays: 0 },
  },
  {
    company: "Nilgiri Safety Solutions", contact: "Joseph Mathew", email: "joseph@nilgiri-safety.example", phone: "+91 94430 55047",
    address: "18 Avinashi Road, Coimbatore 641018",
    text: mail({
      from: "Joseph Mathew", email: "joseph@nilgiri-safety.example", subject: "PPE requirement NS-81",
      body: `Good morning,\n\nPlease send a quotation in INR:\nSafety helmet, yellow - 150 pcs\nNitrile coated work gloves size L - 400 pairs\nHi-vis vest orange, size L - 150 pcs\nClear safety glasses - 200 pcs\n\nDelivery address: 18 Avinashi Road, Coimbatore 641018, by ${longDate(12)}. Payment Net 15.\n\nJoseph Mathew\nNilgiri Safety Solutions\n+91 94430 55047`,
    }),
    items: [
      { find: /helmet/i, sku: "HLM-YEL", quantity: 150 },
      { find: /glove/i, sku: "GLV-NIT-L", quantity: 400, discount: 3 },
      { find: /vest/i, sku: "VST-OR-L", quantity: 150 },
      { find: /glasses/i, sku: "GLS-CLR", quantity: 200 },
    ],
    receivedDaysAgo: 3, owner: "owner", priority: "normal", dueInDays: 2, stage: "draft",
    followUp: { title: "Send the PPE quote to Joseph", dueInDays: 2 },
  },
  {
    company: "Deccan Cold Storage Ltd", contact: "Farah Sheikh", email: "f.sheikh@deccancold.example", phone: "+91 99490 55058",
    address: "Survey 41, Medchal, Hyderabad 501401",
    text: mail({
      from: "Farah Sheikh", email: "f.sheikh@deccancold.example", subject: "Lighting for cold room extension - DCS/19",
      body: `Hello,\n\nWe are extending our cold rooms and need:\n- LED high bay light 150W, IP65: 36 nos\n- LED flood light 50W, outdoor: 14 nos\n- Armoured cable 4 core 16 sq mm: 350 metres\n\nPlease quote in INR, delivered to Survey 41, Medchal, Hyderabad by ${longDate(18)}. Our terms are Net 30.\n\nFarah Sheikh\nDeccan Cold Storage Ltd\n+91 99490 55058`,
    }),
    items: [
      { find: /high bay/i, sku: "LED-HB-150", quantity: 36 },
      { find: /flood/i, sku: "LED-FL-50", quantity: 14 },
      { find: /cable/i, sku: "ARM-4C-16", quantity: 350 },
    ],
    receivedDaysAgo: 2, owner: "rep", priority: "high", dueInDays: 1, stage: "confirmed",
  },
  {
    company: "Greenleaf Interiors", contact: "Rohan Kulkarni", email: "rohan@greenleaf-interiors.example", phone: "+91 97640 55062",
    address: "3rd Floor, Baner Road, Pune 411045",
    text: mail({
      from: "Rohan Kulkarni", email: "rohan@greenleaf-interiors.example", subject: "Office lights",
      body: "Hi,\n\nWe need LED panel lights for an office, the 2x2 feet ones, 40W. Also some MCBs and around 3 boxes of Cat6 cable.\n\nCan you send a price? We need them soon.\n\nThanks\nRohan Kulkarni\nGreenleaf Interiors",
    }),
    items: [],
    receivedDaysAgo: 1, owner: "owner", priority: "normal", dueInDays: 3, stage: "asked",
  },
  {
    company: "Harbour Marine Services", contact: "Leena Fernandes", email: "leena@harbourmarine.example", phone: "+91 98230 55076",
    address: "Mormugao Harbour, Goa 403803",
    text: mail({
      from: "Leena Fernandes", email: "leena@harbourmarine.example", subject: "HM-305 fasteners",
      body: `Please quote in INR for hex bolt M12 x 80 A4-80 stainless steel 316, 1500 pcs, and penetrating oil spray 400 ml, 48 pcs. Delivery to Mormugao Harbour, Goa by ${longDate(10)}. Net 30.\n\nLeena Fernandes\nHarbour Marine Services\n+91 98230 55076`,
    }),
    items: [
      { find: /bolt/i, sku: "HB-M12-80-A4", quantity: 1500 },
      { find: /oil|spray/i, sku: "WD-400", quantity: 48 },
    ],
    receivedDaysAgo: 14, owner: "rep", priority: "low", dueInDays: null, stage: "lost",
    lostReason: "A competitor offered a shorter delivery time",
  },
  {
    company: "Aravali Water Works", contact: "Sunil Rathore", email: "stores@aravali-water.example", phone: "+91 98290 55089",
    address: "RIICO Industrial Area, Udaipur 313003",
    text: mail({
      from: "Sunil Rathore", email: "stores@aravali-water.example", subject: "RFQ AWW-77",
      body: `Sir,\n\nKindly quote in INR:\n1. Gate valve 4 inch cast iron flanged PN16 - 12 nos\n2. Butterfly valve 4 inch ductile iron wafer type - 8 nos\n3. uPVC drainage pipe 110 mm - 90 lengths\n\nSupply at RIICO Industrial Area, Udaipur by ${longDate(30)}.\n\nSunil Rathore\nAravali Water Works\n+91 98290 55089`,
    }),
    items: [],
    receivedDaysAgo: 0, owner: null, priority: "normal", dueInDays: 4, stage: "new",
  },
];
