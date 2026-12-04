import 'package:flutter/material.dart';

import '../core/theme/hatly_theme.dart';

/// The themed "use Hatly Service" card: a soft accent gradient, an icon in a circle, a title, a short line and one
/// action. Shared by an empty sector and a store that has not listed any items yet (owner decision 2026-12-04).
class HatlyServiceInvite extends StatelessWidget {
  const HatlyServiceInvite({
    super.key,
    required this.title,
    required this.description,
    required this.action,
    this.icon = Icons.storefront_outlined,
  });

  final String title;
  final String description;
  final Widget action;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(HatlySpacing.lg),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [p.accentSoft, p.surface],
          begin: AlignmentDirectional.topStart,
          end: AlignmentDirectional.bottomEnd,
        ),
        borderRadius: BorderRadius.circular(HatlyRadius.card),
        border: Border.all(color: p.border),
        boxShadow: HatlyShadows.soft(p),
      ),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: p.surface, shape: BoxShape.circle),
          child: Icon(icon, size: 40, color: p.accent),
        ),
        const SizedBox(height: HatlySpacing.md),
        Semantics(
          header: true,
          child: Text(title,
              textAlign: TextAlign.center,
              style: context.type.title.copyWith(fontWeight: FontWeight.w800)),
        ),
        const SizedBox(height: HatlySpacing.sm),
        Text(description,
            textAlign: TextAlign.center,
            style: context.type.body.copyWith(color: p.textMuted)),
        const SizedBox(height: HatlySpacing.md),
        action,
      ]),
    );
  }
}

/// The small accent pill used as the card's action when the real action is elsewhere on the screen.
class HatlyServicePill extends StatelessWidget {
  const HatlyServicePill({super.key, required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
      decoration: BoxDecoration(
          color: p.accent, borderRadius: BorderRadius.circular(24)),
      child: Text(label,
          style: context.type.small
              .copyWith(color: p.accentOn, fontWeight: FontWeight.w800)),
    );
  }
}
