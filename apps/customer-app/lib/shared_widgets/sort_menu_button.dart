import 'package:flutter/material.dart';
import '../core/theme/hatly_theme.dart';

/// A single, small reusable sort control — used by both the
/// marketplace Vendor List screen and the vendor's own product menu
/// (Discovery & Ranking phase). Purely a display/selection widget: it
/// never computes a ranking itself — the caller passes the resulting
/// value straight through to the real backend query (`sort=...`). The
/// backend remains the sole source of truth for ordering.
class SortMenuButton extends StatelessWidget {
  const SortMenuButton({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
    required this.label,
  });

  /// Null means "no explicit sort" (the backend's own default — for a store's items, the store's menu order).
  final String? value;

  /// (sortValue, displayLabel) pairs, in display order.
  final List<(String, String)> options;
  final ValueChanged<String?> onChanged;
  final String label;

  @override
  Widget build(BuildContext context) {
    final selectedLabel = options
        .firstWhere(
          (o) => o.$1 == value,
          orElse: () => ('', label),
        )
        .$2;

    // Dark Mode fix (audit F-D4): `Colors.grey.shade100`/`HatlyColors.textDark`
    // were fixed light-mode-only colours. Theme-aware now; identical to the
    // old constants in Light Mode.
    final p = context.palette;
    return PopupMenuButton<String?>(
      initialValue: value,
      onSelected: onChanged,
      itemBuilder: (context) => [
        for (final option in options)
          PopupMenuItem<String?>(
            value: option.$1,
            child: Text(option.$2),
          ),
      ],
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: p.surfaceSoft,
          borderRadius: BorderRadius.circular(20),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.sort_rounded, size: 16, color: p.textPrimary),
            const SizedBox(width: 6),
            // Long labels ("Store's menu" at 2× text on a 320 px phone) shorten instead of overflowing.
            Flexible(
              child: Text(
                selectedLabel,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style:
                    const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
