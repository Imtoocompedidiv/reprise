# Sécurité et limites

Reprise traite des classeurs localement dans un Web Worker. Les fichiers ne sont envoyés à aucun service d’analyse. Les ressources de l’application hébergée sont servies par GitHub Pages ; les extensions du navigateur et le système d’exploitation restent hors du périmètre de contrôle de l’application.

## Bornes

20 Mo compressés par XLSX ; 80 Mo décompressés par archive ; 24 Mo par pièce ; 2 000 entrées ZIP ; 250 000 cellules ; 40 feuilles tabulaires ; 2 500 lignes sélectionnées. Le dossier `.reprise` accepte jusqu’à 65 Mo compressés tout en conservant les bornes sur les entrées et l’expansion totale. Les archives proches des bornes peuvent être coûteuses en mémoire.

ZIP64, archives chiffrées, chemins ambigus, doublons, CRC incorrects, DTD, entités XML, macros, objets embarqués/actifs, signatures de documents et connexions de données identifiées sont rejetés. Les fichiers XLS et XLSM ne sont pas acceptés. Ces contrôles ne constituent pas un antivirus ni une sandbox du logiciel Excel dans lequel le résultat sera ouvert.

Les formules originales sont conservées, jamais exécutées par Reprise. Les liens hypertextes et autres contenus passifs peuvent rester dans le classeur. Ne traitez que des documents dont vous connaissez la provenance.

Le moteur refuse les écritures de prix sur les cellules calculées, fusionnées, masquées et sur les cellules verrouillées des feuilles protégées. Une protection de style ambiguë est considérée comme verrouillée. Les prix saisis deviennent des nombres, pas des chaînes interprétables comme formules.

## Intégrité et confidentialité

Une empreinte permet de détecter une modification relativement à une empreinte de confiance. Le rapport n’est pas signé. Une modification coordonnée des fichiers et du rapport n’est pas une preuve d’authenticité. Une comparaison structurelle garantit uniquement les invariants qu’elle vérifie dans le format pris en charge.

Le dossier `.reprise`, le classeur exporté et le rapport peuvent contenir des prix et des noms de fichiers sensibles. Le dossier n’est pas chiffré. Rien n’est enregistré automatiquement dans IndexedDB ou localStorage ; fermer/recharger la page perd les données non sauvegardées.

Pour signaler un problème, ouvrir une demande depuis [le portfolio](https://imtoocompedidiv.github.io/portfolio/#contact) avec un fichier minimal fictif et des étapes de reproduction. N’envoyez pas de bordereaux confidentiels sans accord préalable.
