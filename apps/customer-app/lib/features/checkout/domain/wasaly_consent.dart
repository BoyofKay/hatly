/// F-17 (owner 2026-12-10): the conditions a customer accepts before placing a Wasaly ("وصّلي لمكان") request. The text comes
/// from the server (`GET /orders/wasaly-consent`), so the wording can be corrected without an app release; the server checks the
/// version and that every group was accepted, and stores its own copy of the text with the order.
class WasalyConsentGroup {
  const WasalyConsentGroup({
    required this.code,
    required this.titleEn,
    required this.titleAr,
    required this.textEn,
    required this.textAr,
  });

  final String code;
  final String titleEn;
  final String titleAr;
  final String textEn;
  final String textAr;

  String title(bool arabic) => arabic ? titleAr : titleEn;
  String text(bool arabic) => arabic ? textAr : textEn;

  factory WasalyConsentGroup.fromJson(Map<String, dynamic> json) =>
      WasalyConsentGroup(
        code: json['code'] as String,
        titleEn: json['titleEn'] as String? ?? '',
        titleAr: json['titleAr'] as String? ?? '',
        textEn: json['textEn'] as String? ?? '',
        textAr: json['textAr'] as String? ?? '',
      );
}

class WasalyConsentText {
  const WasalyConsentText({
    required this.version,
    required this.introEn,
    required this.introAr,
    required this.groups,
  });

  final String version;
  final String introEn;
  final String introAr;
  final List<WasalyConsentGroup> groups;

  String intro(bool arabic) => arabic ? introAr : introEn;

  factory WasalyConsentText.fromJson(Map<String, dynamic> json) =>
      WasalyConsentText(
        version: json['version'] as String,
        introEn: json['introEn'] as String? ?? '',
        introAr: json['introAr'] as String? ?? '',
        groups: (json['groups'] as List? ?? const [])
            .map((g) =>
                WasalyConsentGroup.fromJson(Map<String, dynamic>.from(g as Map)))
            .toList(),
      );
}

/// What the customer accepted, sent with the order.
class WasalyConsentAcceptance {
  const WasalyConsentAcceptance({
    required this.version,
    required this.acceptedGroups,
    this.appVersion,
    this.platform,
    this.locale,
  });

  final String version;
  final List<String> acceptedGroups;
  final String? appVersion;
  final String? platform;
  final String? locale;

  WasalyConsentAcceptance copyWith(
          {String? appVersion, String? platform, String? locale}) =>
      WasalyConsentAcceptance(
        version: version,
        acceptedGroups: acceptedGroups,
        appVersion: appVersion ?? this.appVersion,
        platform: platform ?? this.platform,
        locale: locale ?? this.locale,
      );

  Map<String, dynamic> toJson() => {
        'version': version,
        'acceptedGroups': acceptedGroups,
        if (appVersion != null) 'appVersion': appVersion,
        if (platform != null) 'platform': platform,
        if (locale != null) 'locale': locale,
      };
}
