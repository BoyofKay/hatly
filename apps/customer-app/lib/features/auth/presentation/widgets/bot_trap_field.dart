import 'package:flutter/material.dart';

/// PD-034 hidden bot-trap field ("website"). It is never shown, cannot be focused or reached by screen readers or autofill, so a
/// person always leaves it empty. Automated sign-up scripts that fill every field put something in it, and the server then answers
/// "done" without doing anything.
class BotTrapField extends StatelessWidget {
  const BotTrapField({super.key, required this.controller});
  final TextEditingController controller;

  @override
  Widget build(BuildContext context) {
    return Offstage(
      child: ExcludeSemantics(
        child: SizedBox(
          width: 1,
          height: 1,
          child: TextField(
            key: const Key('bot-trap-website'),
            controller: controller,
            enabled: false,
            enableSuggestions: false,
            autocorrect: false,
            autofillHints: null,
          ),
        ),
      ),
    );
  }
}
