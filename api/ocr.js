// ============================================================================
// ReproBench — lecture automatique du bon de commande (fonction serverless)
//
// Le navigateur envoie la photo ici ; seul ce serveur parle à l'API Claude,
// avec la clé ANTHROPIC_API_KEY (jamais dans script.js : elle serait publique).
// Sans cette clé dans Vercel, la fonction répond 503 et AUCUNE photo ne sort :
// ne l'ajouter qu'après accord RGPD (voir README, « Leitura automática »).
// ============================================================================

const Anthropic = require('@anthropic-ai/sdk');
const { createClient } = require('@supabase/supabase-js');
const { SUPABASE_URL, SUPABASE_ANON_KEY } = require('./_auth');

const MODEL = 'claude-opus-5-6';
const MAX_BASE64 = 3 * 1024 * 1024; // la photo est déjà compressée (800 px) par le navigateur

const PROMPT = "Ceci est la photo d'un bon de commande de reconditionnement d'imprimante. "
  + "Identifie la marque (Canon, Toshiba, Kyocera, Konica Minolta, Sharp, Ricoh, HP, ou celle écrite sur le papier) "
  + "et le modèle de l'imprimante. Si un champ est illisible, laisse une chaîne vide.";

const SCHEMA = {
  type: 'object',
  properties: { brand: { type: 'string' }, model: { type: 'string' } },
  required: ['brand', 'model'],
  additionalProperties: false
};

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Méthode non autorisée.' }); }
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'Lecture automatique non activée.' });

  // Tout compte connecté peut l'utiliser (pas seulement les Admins)
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Non authentifié.' });
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data: userData, error: userErr } = await sb.auth.getUser(token);
  if (userErr || !userData || !userData.user) return res.status(401).json({ error: 'Session expirée : reconnectez-vous.' });

  const { image } = req.body || {};
  const match = typeof image === 'string' && image.length <= MAX_BASE64
    ? /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(image) : null;
  if (!match) return res.status(400).json({ error: 'Photo invalide ou trop lourde.' });

  try {
    const client = new Anthropic({ timeout: 30000, maxRetries: 1 });
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 16000, // la réflexion du modèle compte dans cette limite
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: match[1] } },
          { type: 'text', text: PROMPT }
        ]
      }]
    });
    // Refus, réponse coupée ou hors format : on n'utilise rien, saisie à la main
    if (message.stop_reason !== 'end_turn') {
      console.error('ocr: stop_reason', message.stop_reason);
      return res.status(502).json({ error: 'Lecture impossible.' });
    }
    const text = message.content.filter(b => b.type === 'text').pop();
    const { brand, model } = JSON.parse(text.text);
    return res.status(200).json({ brand: brand.trim(), model: model.trim() });
  } catch (err) {
    // Statut et type seulement : ni la photo ni la clé dans les journaux
    console.error('ocr:', err && err.name, err && err.status);
    return res.status(502).json({ error: 'Lecture impossible.' });
  }
};
