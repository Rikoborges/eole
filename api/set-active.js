// ============================================================================
// ReproBench — activer / désactiver un compte (fonction serverless)
//
// Inactif = plus aucune connexion : le login est suspendu dans Supabase Auth
// (ban), les sessions ouvertes ne peuvent plus se renouveler, et la base
// refuse toute écriture d'un compte inactif (supabase/depart-collaborateur.sql).
// Réversible : réactiver rend l'accès avec le même identifiant et l'historique.
// ============================================================================

const { requireAdmin, canActOn, validId } = require('./_auth');
const BAN = '876000h'; // ~100 ans : suspendu jusqu'à réactivation

module.exports = async function handler(req, res) {
  const ctx = await requireAdmin(req, res); if (!ctx) return;
  const { userId, active } = req.body || {};
  if (!validId(userId) || typeof active !== 'boolean') return res.status(400).json({ error: 'Requête invalide.' });
  if (userId === ctx.caller.id && !active) return res.status(400).json({ error: 'Vous ne pouvez pas désactiver votre propre compte.' });
  if (!(await canActOn(ctx, userId))) return res.status(403).json({ error: 'Ce compte est Admin : seul le super admin peut le modifier.' });

  const { admin } = ctx;
  const { data: fiche } = await admin.from('collaborateurs').select('anonymized_at').eq('user_id', userId).maybeSingle();
  if (active && fiche && fiche.anonymized_at) return res.status(409).json({ error: 'Compte anonymisé : il ne peut plus être réactivé.' });

  const { data: u, error } = await admin.auth.admin.updateUserById(userId, { ban_duration: active ? 'none' : BAN });
  // Ancien « Supprimer l'accès » : le login n'existe plus, seule la fiche revient
  const noLogin = error && /not found|deleted/i.test(error.message || '');
  if (error && !noLogin) return res.status(400).json({ error: error.message });

  const { error: e2 } = await admin.from('collaborateurs').update({ active }).eq('user_id', userId);
  if (e2) return res.status(400).json({ error: e2.message });
  if (active && u && u.user && u.user.email) await admin.from('login_guard').delete().eq('email', u.user.email.toLowerCase());

  return res.status(200).json({ ok: true, active, noLogin: !!(active && noLogin) });
};
