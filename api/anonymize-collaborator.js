// ============================================================================
// ReproBench — anonymiser un ex-collaborateur (RGPD, fonction serverless)
//
// Le nom devient « Ex-collaborateur NN », les commentaires libres, les heures
// de connexion, le chrono et la photo de profil sont effacés, l'adresse de
// connexion est remplacée et le compte reste suspendu. Les heures, quantités
// et machines restent (statistiques justes). Irréversible.
// Réservé aux Admins ; le compte doit d'abord être désactivé.
// ============================================================================

const crypto = require('crypto');
const { requireAdmin, canActOn, validId } = require('./_auth');

module.exports = async function handler(req, res) {
  const ctx = await requireAdmin(req, res); if (!ctx) return;
  const { userId } = req.body || {};
  if (!validId(userId)) return res.status(400).json({ error: 'Collaborateur invalide.' });
  if (userId === ctx.caller.id) return res.status(400).json({ error: 'Vous ne pouvez pas anonymiser votre propre compte.' });
  if (!(await canActOn(ctx, userId))) return res.status(403).json({ error: 'Ce compte est Admin : seul le super admin peut l\'anonymiser.' });

  const { admin } = ctx;
  const { data: fiche } = await admin.from('collaborateurs').select('active').eq('user_id', userId).maybeSingle();
  if (!fiche) return res.status(404).json({ error: 'Collaborateur introuvable.' });
  if (fiche.active) return res.status(409).json({ error: 'Désactivez d\'abord le compte.' });

  const { data: before } = await admin.auth.admin.getUserById(userId);
  const oldEmail = before && before.user && before.user.email ? before.user.email.toLowerCase() : null;

  const { data: label, error } = await admin.rpc('anonymize_collaborateur', { p_user: userId });
  if (error) {
    const missing = /anonymize_collaborateur|PGRST202|does not exist|Could not find/i.test(error.message || '');
    return res.status(missing ? 409 : 500).json({ error: missing ? 'Anonymisation pas encore installée : lancez supabase/depart-collaborateur.sql dans Supabase.' : 'Anonymisation impossible : ' + error.message });
  }

  // Login : adresse remplacée, nom retiré, compte suspendu (le compte reste,
  // car les déclarations y sont rattachées). Ignoré si le login n'existe plus.
  if (before && before.user) {
    const anonEmail = 'ex-' + crypto.randomBytes(6).toString('hex') + '@anonyme.eole-reco.vercel.app';
    const { error: e2 } = await admin.auth.admin.updateUserById(userId, { email: anonEmail, email_confirm: true, user_metadata: { name: null }, ban_duration: '876000h' });
    if (e2) return res.status(500).json({ error: 'Nom anonymisé, mais l\'adresse de connexion n\'a pas pu être remplacée : ' + e2.message });
  }
  await admin.storage.from('avatars').remove([`${userId}/avatar.jpg`]).catch(() => {});
  if (oldEmail) await admin.from('login_guard').delete().eq('email', oldEmail);

  return res.status(200).json({ ok: true, label });
};
