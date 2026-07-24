require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const crypto = require('crypto');
const path = require("path");

const app = express();
app.use(express.static(path.join(__dirname, "public")));
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3001;

// ---------- Middleware ----------
app.use(cors());
app.use(express.json({ limit: '100mb' }));
app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ---------- Gemini ----------
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || null;
let genAI = null;
if (GEMINI_API_KEY) {
  genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
  console.log('✅ Gemini AI initialized.');
} else {
  console.warn('⚠️  GEMINI_API_KEY not set. All AI features will use mock data.');
}

// ---------- Mock Users ----------
const users = [
  { id: 1, username: 'citizen', password: 'pass', name: 'John Doe', role: 'citizen' },
  { id: 2, username: 'officer', password: 'pass', name: 'Officer Jane', role: 'officer' },
  { id: 3, username: 'driver', password: 'pass', name: 'Driver Mike', role: 'driver', assignedTruck: 'T-001' },
];

// ---------- Data ----------
let reports = {};
let idCounter = 1000;

let trucks = [
  { id: 'T-001', name: 'Compactor #1', location: { lat: 12.935, lng: 77.624 }, capacity: 5000, currentLoad: 1200, status: 'available', driverId: 'driver' },
  { id: 'T-002', name: 'Dumper #2', location: { lat: 12.932, lng: 77.618 }, capacity: 8000, currentLoad: 3400, status: 'available', driverId: null },
  { id: 'T-003', name: 'Recycling Van', location: { lat: 12.940, lng: 77.630 }, capacity: 3000, currentLoad: 500, status: 'available', driverId: null },
  { id: 'T-004', name: 'Open Truck #4', location: { lat: 12.928, lng: 77.615 }, capacity: 6000, currentLoad: 5000, status: 'on_route', driverId: null },
];

// ---------- STATUS_FLOW ----------
const STATUS_FLOW = [
  'submitted', 'analyzing', 'pending_approval', 'approved',
  'assigned', 'en_route', 'collected', 'verification_required', 'verified_closed'
];

// ---------- Officer Feedback ----------
let officerFeedback = {};
const DISPOSAL_CENTERS = ['Recycling', 'Composting', 'Landfill', 'Hazardous Treatment'];

// ---------- Helpers ----------
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const φ1 = lat1 * Math.PI / 180;
  const φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
            Math.cos(φ1) * Math.cos(φ2) *
            Math.sin(Δλ/2) * Math.sin(Δλ/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

function textSimilarity(a, b) {
  if (!a || !b) return 0;
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (s1 === s2) return 1;
  const words1 = s1.split(/\s+/);
  const words2 = s2.split(/\s+/);
  const common = words1.filter(w => words2.includes(w));
  return common.length / Math.max(words1.length, words2.length);
}

function extractJSON(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (match) {
    try { return JSON.parse(match[0]); } catch (e) { return null; }
  }
  return null;
}

// ---------- AI Analysis ----------
async function analyzeImageWithGemini(base64Image, promptSuffix = '') {
  if (!genAI) {
    return {
      wasteType: ['Mixed','Plastic','Organic','Construction','E-waste','Metal'][Math.floor(Math.random()*6)],
      hazardLevel: ['Low','Medium','High'][Math.floor(Math.random()*3)],
      estimatedQuantity: (Math.random()*80+10).toFixed(1)+' kg',
      estimatedVolume: (Math.random()*2+0.5).toFixed(2)+' m³',
      confidenceScore: (Math.random()*15+80).toFixed(0)+'%',
      suggestedVehicle: ['Compactor Truck','Dumper','Recycling Van','Open Truck'][Math.floor(Math.random()*4)],
      suggestedPriority: ['Low','Medium','High'][Math.floor(Math.random()*3)],
      disposalCenter: DISPOSAL_CENTERS[Math.floor(Math.random()*DISPOSAL_CENTERS.length)]
    };
  }

  let base64Data = base64Image.includes('base64,') ? base64Image.split('base64,')[1] : base64Image;
  const prompt = `You are a waste management AI. Analyze this image of waste/garbage. 
  Return a **valid JSON object only** with keys: "wasteType", "hazardLevel" (Low/Medium/High), 
  "estimatedQuantity" (string), "estimatedVolume" (string), "confidenceScore" (string), 
  "suggestedVehicle" (string), "suggestedPriority" (Low/Medium/High), 
  "disposalCenter" (one of: Recycling, Composting, Landfill, Hazardous Treatment).
  ${promptSuffix}`;

  const models = ['gemini-1.5-pro', 'gemini-1.0-pro', 'gemini-1.5-flash'];
  let lastError = null;
  for (let modelName of models) {
    try {
      console.log(`🧠 Trying model: ${modelName}`);
      const model = genAI.getGenerativeModel({ model: modelName });
      const result = await model.generateContent([prompt, { inlineData: { mimeType: 'image/jpeg', data: base64Data } }]);
      const text = result.response.text();
      const json = extractJSON(text);
      if (json && json.wasteType) {
        console.log(`✅ Success with ${modelName}`);
        return json;
      }
    } catch (e) {
      console.warn(`❌ Model ${modelName} failed:`, e.message);
      lastError = e;
    }
  }
  console.error('❌ All Gemini models failed. Using mock data.');
  return {
    wasteType: ['Mixed','Plastic','Organic','Construction','E-waste','Metal'][Math.floor(Math.random()*6)],
    hazardLevel: ['Low','Medium','High'][Math.floor(Math.random()*3)],
    estimatedQuantity: (Math.random()*80+10).toFixed(1)+' kg',
    estimatedVolume: (Math.random()*2+0.5).toFixed(2)+' m³',
    confidenceScore: (Math.random()*15+80).toFixed(0)+'%',
    suggestedVehicle: ['Compactor Truck','Dumper','Recycling Van','Open Truck'][Math.floor(Math.random()*4)],
    suggestedPriority: ['Low','Medium','High'][Math.floor(Math.random()*3)],
    disposalCenter: DISPOSAL_CENTERS[Math.floor(Math.random()*DISPOSAL_CENTERS.length)]
  };
}

// ---------- Image Similarity ----------
async function areSameGarbageImage(img1Base64, img2Base64) {
  if (genAI) {
    try {
      const b1 = img1Base64.includes('base64,') ? img1Base64.split('base64,')[1] : img1Base64;
      const b2 = img2Base64.includes('base64,') ? img2Base64.split('base64,')[1] : img2Base64;
      const model = genAI.getGenerativeModel({ model: 'gemini-1.5-pro' });
      const prompt = `You are an AI that compares two images of garbage piles.
      Image 1 and Image 2 are both photos of waste/garbage.
      Determine if they show the EXACT SAME pile of garbage (same waste items, same location, same arrangement) or if they are different piles.
      Return ONLY JSON: {"same": true/false, "reason": "short explanation"}. Be strict.`;
      const result = await model.generateContent([
        prompt,
        { inlineData: { mimeType: 'image/jpeg', data: b1 } },
        { inlineData: { mimeType: 'image/jpeg', data: b2 } }
      ]);
      const text = result.response.text();
      const json = extractJSON(text);
      if (json && typeof json.same === 'boolean') return json.same;
    } catch (e) {
      console.warn('Gemini image comparison failed, falling back to hash:', e.message);
    }
  }
  // Fallback: compare SHA256 hashes (exact duplicate detection)
  const hash1 = crypto.createHash('sha256').update(img1Base64).digest('hex');
  const hash2 = crypto.createHash('sha256').update(img2Base64).digest('hex');
  const isSame = hash1 === hash2;
  console.log(`🔍 Hash comparison: ${isSame ? 'SAME' : 'DIFFERENT'}`);
  return isSame;
}

// ---------- Duplicate Detection ----------
async function findDuplicate(newReport) {
  const candidates = Object.values(reports).filter(r =>
    r.id !== newReport.id &&
    !['verified_closed', 'rejected', 'duplicate_merged'].includes(r.status) &&
    r.beforeImages && r.beforeImages.length > 0
  );
  for (let r of candidates) {
    let locationMatch = false;
    if (r.lat && r.lng && newReport.lat && newReport.lng) {
      const dist = haversineDistance(r.lat, r.lng, newReport.lat, newReport.lng);
      if (dist < 50) locationMatch = true;
    } else {
      const sim = textSimilarity(r.location, newReport.location);
      if (sim > 0.7) locationMatch = true;
    }
    if (!locationMatch) continue;
    if (genAI) {
      const same = await areSameGarbageImage(newReport.beforeImages[0], r.beforeImages[0]);
      if (same === true) return r;
    } else {
      console.log('ℹ️ Gemini not available – skipping duplicate check for', newReport.id);
    }
  }
  return null;
}

// ---------- Verification ----------
async function compareImages(beforeBase64, afterBase64) {
  const beforeClean = beforeBase64.includes('base64,') ? beforeBase64.split('base64,')[1] : beforeBase64;
  const afterClean = afterBase64.includes('base64,') ? afterBase64.split('base64,')[1] : afterBase64;
  if (beforeClean === afterClean) {
    return { match: false, message: 'The after image is identical to the before image – no collection detected.' };
  }
  if (!genAI) {
    return { match: false, message: 'AI verification not available. Please upload a clear after photo.' };
  }
  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-1.5-pro' });
    const prompt = `You are a waste collection verification AI.
    Image 1 (BEFORE) has garbage. Image 2 (AFTER) should be clean.
    Compare carefully. If the after image still has visible waste, or if it looks identical to before, return match=false.
    Return JSON: {"match": boolean, "message": string}. Be strict.`;
    const result = await model.generateContent([
      prompt,
      { inlineData: { mimeType: 'image/jpeg', data: beforeClean } },
      { inlineData: { mimeType: 'image/jpeg', data: afterClean } }
    ]);
    const text = result.response.text();
    const json = extractJSON(text);
    if (json && typeof json.match === 'boolean') {
      json.match = Boolean(json.match);
      return json;
    }
    return { match: false, message: 'AI could not parse comparison.' };
  } catch (e) {
    console.error('Verification error:', e);
    return { match: false, message: 'Verification error – please retry.' };
  }
}

// ---------- Hotspot Prediction ----------
function predictHotspots() {
  const active = Object.values(reports).filter(r => !['verified_closed','rejected','duplicate_merged'].includes(r.status));
  const hotspots = [];
  if (active.length === 0) {
    const today = new Date().getDay();
    if (today === 5 || today === 6) {
      hotspots.push({ location: 'HSR Layout Sector 1', confidence: 85, reason: 'Weekend market waste' });
      hotspots.push({ location: 'Koramangala 5th Block', confidence: 72, reason: 'Restaurant cluster' });
    } else {
      hotspots.push({ location: 'BTM Layout 1st Stage', confidence: 78, reason: 'High residential density' });
    }
    return hotspots;
  }
  const groups = {};
  active.forEach(r => {
    const key = r.location.substring(0, 12);
    if (!groups[key]) groups[key] = [];
    groups[key].push(r);
  });
  Object.keys(groups).forEach(key => {
    if (groups[key].length > 1) {
      hotspots.push({
        location: key + '...',
        confidence: Math.min(80 + groups[key].length * 5, 98),
        reason: `${groups[key].length} recent complaints in this area`
      });
    }
  });
  if (hotspots.length === 0) {
    hotspots.push({ location: 'HSR Layout', confidence: 60, reason: 'Historical pattern' });
  }
  return hotspots;
}

// ---------- Broadcast ----------
function broadcastUpdate(report) { io.emit('report_update', report); }
function broadcastTruckLocation(truckId, lat, lng) { io.emit('truck_location', { truckId, lat, lng }); }

// ---------- GPS Simulation ----------
function simulateTruckGPS(reportId) {
  const report = reports[reportId];
  if (!report || !['assigned','en_route'].includes(report.status)) return;
  const truck = trucks.find(t => t.id === report.assignedTruck);
  if (!truck) return;
  let { lat, lng } = truck.location;
  const targetLat = report.lat || 12.935;
  const targetLng = report.lng || 77.624;
  const interval = setInterval(() => {
    const r = reports[reportId];
    if (!r || r.status === 'verified_closed' || r.status === 'rejected') {
      clearInterval(interval);
      return;
    }
    lat += (targetLat - lat) * 0.05 + (Math.random() - 0.5) * 0.002;
    lng += (targetLng - lng) * 0.05 + (Math.random() - 0.5) * 0.002;
    truck.location = { lat, lng };
    broadcastTruckLocation(truck.id, lat, lng);
  }, 3000);
}

// ---------- Dynamic Route Replanning ----------
function reassignTruckForPriority(report) {
  if (report.aiAnalysis.suggestedPriority === 'High' && !report.assignedTruck) {
    const available = trucks.filter(t => t.status === 'available' && (t.currentLoad + parseFloat(report.aiAnalysis.estimatedQuantity) <= t.capacity));
    if (available.length) {
      const sorted = available.sort((a,b) => {
        const distA = haversineDistance(a.location.lat, a.location.lng, report.lat || 12.935, report.lng || 77.624);
        const distB = haversineDistance(b.location.lat, b.location.lng, report.lat || 12.935, report.lng || 77.624);
        return distA - distB;
      });
      const truck = sorted[0];
      truck.status = 'on_route';
      truck.currentLoad += parseFloat(report.aiAnalysis.estimatedQuantity) || 100;
      report.assignedTruck = truck.id;
      report.status = 'assigned';
      report.timeline.push({ status: 'assigned', timestamp: new Date().toLocaleTimeString(), message: `Dynamic route replanning: assigned ${truck.id}` });
      simulateTruckGPS(report.id);
      broadcastUpdate(report);
      return true;
    }
  }
  return false;
}

// ---------- Auto Status Scheduler ----------
function updateReportStatus(reportId) {
  const report = reports[reportId];
  if (!report || !report.isActive) return;
  const currentIdx = STATUS_FLOW.indexOf(report.status);
  if (currentIdx === -1 || currentIdx >= STATUS_FLOW.length - 1) return;
  let nextStatus = STATUS_FLOW[currentIdx + 1];
  if (report.status === 'approved' && !report.assignedTruck) {
    if (!reassignTruckForPriority(report)) {
      const available = trucks.filter(t => t.status === 'available' && (t.currentLoad + parseFloat(report.aiAnalysis.estimatedQuantity) <= t.capacity));
      if (available.length) {
        const truck = available[0];
        truck.status = 'on_route';
        truck.currentLoad += parseFloat(report.aiAnalysis.estimatedQuantity) || 100;
        report.assignedTruck = truck.id;
        nextStatus = 'assigned';
        simulateTruckGPS(reportId);
      } else {
        return;
      }
    } else {
      nextStatus = 'assigned';
    }
  }
  if (report.status === 'en_route') return;
  report.status = nextStatus;
  report.timeline.push({
    status: nextStatus,
    timestamp: new Date().toLocaleTimeString(),
    message: `Auto‑transition to ${nextStatus.replace('_', ' ')}`
  });
  broadcastUpdate(report);
  if (nextStatus === 'assigned' || nextStatus === 'en_route') {
    setTimeout(() => updateReportStatus(reportId), 8000);
  }
}

// ========== API ENDPOINTS ==========

// ---------- Registration ----------
app.post('/api/register', (req, res) => {
  const { username, password, name, role } = req.body;
  if (!username || !password || !name || !role) {
    return res.status(400).json({ success: false, message: 'All fields are required' });
  }
  if (password.length < 4) {
    return res.status(400).json({ success: false, message: 'Password must be at least 4 characters' });
  }
  if (users.find(u => u.username === username)) {
    return res.status(400).json({ success: false, message: 'Username already taken' });
  }
  const newUser = { id: users.length + 1, username, password, name, role: role || 'citizen' };
  users.push(newUser);
  const { password: _, ...userData } = newUser;
  res.status(201).json({ success: true, user: userData, message: 'Registration successful! Please login.' });
});

// ---------- Login ----------
app.post('/api/login', (req, res) => {
  console.log('📩 Login attempt:', req.body.username);
  const { username, password } = req.body;
  const user = users.find(u => u.username === username && u.password === password);
  if (user) {
    const { password, ...userData } = user;
    res.json({ success: true, user: userData });
  } else {
    res.status(401).json({ success: false, message: 'Invalid username or password' });
  }
});

app.post('/api/logout', (req, res) => {
  res.json({ success: true });
});

// ---------- Reports ----------
app.get('/api/reports', (req, res) => {
  const list = Object.values(reports).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ reports: list });
});

app.get('/api/trucks', (req, res) => {
  res.json({ trucks });
});

app.get('/api/predictions', (req, res) => {
  const predictions = predictHotspots();
  res.json({ predictions });
});

// ---------- Submit Report ----------
app.post('/api/report', async (req, res) => {
  const { images, location, address, description, lat, lng } = req.body;
  if (!images || !images.length) return res.status(400).json({ error: 'At least one image required' });
  const id = `C-${++idCounter}`;
  console.log(`📝 Processing report ${id}...`);

  const aiResult = await analyzeImageWithGemini(images[0]);
  console.log(`📊 AI analysis for ${id}:`, aiResult);

  const newReport = {
    id,
    location: location || address || 'Auto-detected',
    address: address || '',
    lat: lat || null,
    lng: lng || null,
    description: description || '',
    beforeImages: images,
    afterImages: [],
    status: 'submitted',
    aiAnalysis: aiResult || { wasteType: 'Unknown', hazardLevel: 'Medium', estimatedQuantity: '30 kg', disposalCenter: 'Landfill' },
    officerAction: null,
    assignedTruck: null,
    verificationAttempts: 0,
    duplicateOf: null,
    timeline: [{ status: 'submitted', timestamp: new Date().toLocaleTimeString(), message: 'Report submitted' }],
    isActive: true,
    createdAt: new Date().toISOString()
  };

  let duplicate = null;
  if (genAI) {
    duplicate = await findDuplicate(newReport);
    if (duplicate) console.log(`🔗 Duplicate detected: ${id} merged with ${duplicate.id}`);
  } else {
    console.log('ℹ️ Gemini not available – skipping duplicate check.');
  }

  if (duplicate) {
    newReport.duplicateOf = duplicate.id;
    newReport.status = 'duplicate_merged';
    newReport.isActive = false;
    newReport.timeline.push({ status: 'duplicate_merged', timestamp: new Date().toLocaleTimeString(), message: `Merged with existing report ${duplicate.id}` });
    reports[id] = newReport;
    duplicate.timeline.push({ status: 'duplicate', timestamp: new Date().toLocaleTimeString(), message: `Duplicate report ${id} merged into this` });
    broadcastUpdate(duplicate);
    return res.status(201).json({ report: newReport, duplicate: true, originalId: duplicate.id });
  }

  reports[id] = newReport;
  setTimeout(() => {
    const r = reports[id];
    if (!r) return;
    r.status = 'analyzing';
    r.timeline.push({ status: 'analyzing', timestamp: new Date().toLocaleTimeString(), message: 'AI analysis done' });
    broadcastUpdate(r);
    setTimeout(() => {
      if (reports[id]) {
        reports[id].status = 'pending_approval';
        reports[id].timeline.push({ status: 'pending_approval', timestamp: new Date().toLocaleTimeString(), message: 'Awaiting officer' });
        broadcastUpdate(reports[id]);
      }
    }, 2000);
  }, 1000);
  res.status(201).json({ report: newReport, duplicate: false });
});

// ---------- Officer Action ----------
app.post('/api/officer/action/:id', (req, res) => {
  const { action, modifiedData, truckId } = req.body;
  const report = reports[req.params.id];
  if (!report) return res.status(404).json({ error: 'Not found' });

  if (action === 'approve') {
    if (report.status !== 'pending_approval') return res.status(400).json({ error: 'Not pending' });
    report.status = 'approved';
    report.officerAction = 'approved';
    report.timeline.push({ status: 'approved', timestamp: new Date().toLocaleTimeString(), message: 'Officer approved' });

    if (truckId) {
      const truck = trucks.find(t => t.id === truckId);
      if (truck && truck.status === 'available') {
        truck.status = 'on_route';
        truck.currentLoad += parseFloat(report.aiAnalysis.estimatedQuantity) || 100;
        report.assignedTruck = truck.id;
        report.status = 'assigned';
        report.timeline.push({ status: 'assigned', timestamp: new Date().toLocaleTimeString(), message: `Truck ${truck.id} assigned` });
        simulateTruckGPS(report.id);
      }
    }
    if (report.status === 'approved') {
      if (!reassignTruckForPriority(report)) {
        const available = trucks.filter(t => t.status === 'available' && (t.currentLoad + parseFloat(report.aiAnalysis.estimatedQuantity) <= t.capacity));
        if (available.length) {
          const truck = available[0];
          truck.status = 'on_route';
          truck.currentLoad += parseFloat(report.aiAnalysis.estimatedQuantity) || 100;
          report.assignedTruck = truck.id;
          report.status = 'assigned';
          report.timeline.push({ status: 'assigned', timestamp: new Date().toLocaleTimeString(), message: `Auto-assigned ${truck.id}` });
          simulateTruckGPS(report.id);
        } else {
          report.timeline.push({ status: 'approved', timestamp: new Date().toLocaleTimeString(), message: 'No truck available – waiting' });
        }
      }
    }
    if (report.status === 'assigned') {
      setTimeout(() => updateReportStatus(report.id), 2000);
    }
    broadcastUpdate(report);
  } else if (action === 'reject') {
    report.status = 'rejected';
    report.officerAction = 'rejected';
    report.isActive = false;
    report.timeline.push({ status: 'rejected', timestamp: new Date().toLocaleTimeString(), message: 'Officer rejected' });
    broadcastUpdate(report);
  } else if (action === 'edit') {
    if (modifiedData) {
      const key = report.id;
      if (!officerFeedback[key]) officerFeedback[key] = {};
      Object.keys(modifiedData).forEach(k => {
        officerFeedback[key][k] = modifiedData[k];
      });
      Object.assign(report.aiAnalysis, modifiedData);
      report.officerAction = 'modified';
      report.timeline.push({ status: 'modified', timestamp: new Date().toLocaleTimeString(), message: 'Officer edited AI data' });
      broadcastUpdate(report);
    }
  }
  res.json({ report });
});

// ---------- Driver Action ----------
app.post('/api/driver/action/:id', (req, res) => {
  const { action } = req.body;
  const report = reports[req.params.id];
  if (!report) return res.status(404).json({ error: 'Not found' });

  if (action === 'start_route' && report.status === 'assigned') {
    report.status = 'en_route';
    report.timeline.push({ status: 'en_route', timestamp: new Date().toLocaleTimeString(), message: 'Driver started route' });
    broadcastUpdate(report);
    setTimeout(() => {
      if (reports[req.params.id] && reports[req.params.id].status === 'en_route') {
        const r = reports[req.params.id];
        r.status = 'collected';
        r.timeline.push({ status: 'collected', timestamp: new Date().toLocaleTimeString(), message: 'Waste collected' });
        r.status = 'verification_required';
        r.timeline.push({ status: 'verification_required', timestamp: new Date().toLocaleTimeString(), message: 'Verification required' });
        broadcastUpdate(r);
      }
    }, 10000);
  } else if (action === 'collect' && report.status === 'en_route') {
    report.status = 'collected';
    report.timeline.push({ status: 'collected', timestamp: new Date().toLocaleTimeString(), message: 'Waste collected' });
    report.status = 'verification_required';
    report.timeline.push({ status: 'verification_required', timestamp: new Date().toLocaleTimeString(), message: 'Verification required' });
    broadcastUpdate(report);
  } else {
    return res.status(400).json({ error: 'Invalid action' });
  }
  res.json({ report });
});

// ---------- Verification ----------
app.post('/api/verify/:id', async (req, res) => {
  const { afterImages } = req.body;
  const report = reports[req.params.id];
  if (!report) return res.status(404).json({ error: 'Not found' });
  if (report.status !== 'verification_required') {
    return res.status(400).json({ error: 'Not in verification state' });
  }
  if (!afterImages || !afterImages.length) {
    return res.status(400).json({ error: 'After images required' });
  }
  const primaryBefore = report.beforeImages[0];
  const primaryAfter = afterImages[0];
  const verification = await compareImages(primaryBefore, primaryAfter);
  report.afterImages = afterImages;
  if (verification.match) {
    report.status = 'verified_closed';
    report.isActive = false;
    report.timeline.push({ status: 'verified_closed', timestamp: new Date().toLocaleTimeString(), message: '✅ Verified & closed' });
  } else {
    report.verificationAttempts = (report.verificationAttempts || 0) + 1;
    report.timeline.push({
      status: 'verification_required',
      timestamp: new Date().toLocaleTimeString(),
      message: `❌ Verification failed: ${verification.message || 'Waste still present. Please retry.'}`
    });
  }
  broadcastUpdate(report);
  res.json({ report, verification });
});

// ========== NEW: Create Driver (Officer only) ==========
app.post('/api/admin/create-driver', (req, res) => {
  const { officerUsername, username, password, name, truckId } = req.body;

  // 1. Authorize officer
  const officer = users.find(u => u.username === officerUsername && u.role === 'officer');
  if (!officer) {
    return res.status(403).json({ success: false, message: 'Unauthorized – officer not found' });
  }

  // 2. Validate input
  if (!username || !password || !name || !truckId) {
    return res.status(400).json({ success: false, message: 'All fields are required' });
  }
  if (password.length < 4) {
    return res.status(400).json({ success: false, message: 'Password must be at least 4 characters' });
  }
  if (users.find(u => u.username === username)) {
    return res.status(400).json({ success: false, message: 'Username already taken' });
  }

  // 3. Validate truck exists and is not already assigned to another driver
  const truck = trucks.find(t => t.id === truckId);
  if (!truck) {
    return res.status(400).json({ success: false, message: 'Truck not found' });
  }

  // Check if any existing driver already uses this truck
  const existingDriver = users.find(u => u.role === 'driver' && u.assignedTruck === truckId);
  if (existingDriver) {
    return res.status(400).json({
      success: false,
      message: `Truck ${truckId} is already assigned to driver ${existingDriver.name}`
    });
  }

  // 4. Create driver user
  const newDriver = {
    id: users.length + 1,
    username,
    password,
    name,
    role: 'driver',
    assignedTruck: truckId,
    createdAt: new Date().toISOString()
  };
  users.push(newDriver);

  // 5. (Optional) Mark truck as assigned (store driverId)
  truck.driverId = newDriver.username;
  // You may also set truck.status = 'assigned' if you want, but we keep it 'available' for now.

  // 6. Return success (omit password)
  const { password: _, ...driverData } = newDriver;
  res.status(201).json({
    success: true,
    user: driverData,
    message: 'Driver account created successfully'
  });
});

// ---------- Test Route ----------
app.get('/test', (req, res) => {
  res.json({ message: 'Server is alive!' });
});

// ---------- Static Files ----------
app.use(express.static('public'));

// ---------- Catch-all ----------
app.get('*', (req, res) => {
  res.sendFile(__dirname + '/public/index.html');
});

// ---------- WebSocket ----------
io.on('connection', (socket) => {
  console.log('🔌 Client connected');
  trucks.forEach(t => {
    socket.emit('truck_location', { truckId: t.id, lat: t.location.lat, lng: t.location.lng });
  });
});

// ---------- Start ----------
server.listen(PORT, () => {
  console.log(`🚀 WasteSync server running on http://localhost:${PORT}`);
  console.log(`🔑 Gemini: ${GEMINI_API_KEY ? '✅' : '❌ (mock)'}`);
  console.log(`🔌 WebSocket active`);
});