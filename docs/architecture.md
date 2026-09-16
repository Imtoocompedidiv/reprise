# Architecture et invariants

## Flux

```mermaid
flowchart LR
  B[Ancien modèle] --> Z[ZIP borné + CRC32]
  O[Offre chiffrée] --> Z
  N[Nouveau modèle] --> Z
  Z --> X[Lecture OOXML]
  X --> M[Repérage explicite]
  M --> A[Associations uniques]
  A --> H[Affectation globale des candidats]
  H --> P[Propositions + empreintes]
  P --> U[Arbitrage humain]
  U --> W[Liste d'écritures autorisées]
  W --> E[Modification ciblée du nouveau XLSX]
  E --> V[Relecture + invariants]
  V --> R[Classeur + rapport]
```

`src/core` ne dépend pas de React. Le Web Worker possède les originaux et leurs pièces OOXML ; l’interface reçoit des vues sérialisables. La CLI utilise exactement le même moteur. L’application n’a aucun backend de traitement.

## Lecture défensive

Le lecteur inspecte le répertoire central ZIP avant décompression, rejette chemins ambigus, doublons, entrées superposées, chiffrement et ZIP64, puis contrôle tailles déclarées, tailles réellement produites et CRC32. La décompression avance par blocs compressés de 4 Ko pour limiter l’expansion transitoire, y compris si les tailles annoncées sont fausses.

Les XML sont lus avec `@xmldom/xmldom`. DTD et déclarations d’entités sont refusées ; une erreur ou un avertissement de réparation XML arrête le traitement. Le lecteur résout les relations de feuille et les textes partagés et relève les protections, les lignes/colonnes masquées, les fusions et les plages de formules matricielles/partagées.

## Rapprochement à trois versions

1. Extraire les lignes selon le repérage explicitement affiché à l’utilisateur. Les lignes sans désignation, ou sans aucun autre champ métier, sont ignorées.
2. Retrouver le poste de l’ancien modèle dans l’offre en comparant référence, désignation, unité et quantité. Une identité dupliquée est impropre à une reprise automatique de prix.
3. Réserver les associations manuelles, puis les références uniques, puis les contenus uniques.
4. Construire le graphe des candidats restants. Similarité de tokens et trigrammes, petit bonus d’unité et de référence ; seules les arêtes de score ≥ 0,46 sont retenues.
5. Résoudre chaque composante avec une affectation hongroise, en ajoutant des colonnes fictives permettant l’absence d’association. Une association doit dépasser 0,58. Un groupe de plus de 64 postes d’un côté reste manuel pour éviter une explosion combinatoire.
6. Mesurer la marge avec les alternatives côté cible et côté source. Une marge inférieure à 0,12 est ambiguë. **Tous les rapprochements approchés nécessitent de toute façon un arbitrage.**

La normalisation employée pour trouver des candidats est volontairement plus tolérante que celle employée pour autoriser une reprise directe. Les ponctuations techniques changées restent visibles et déclenchent une vérification. Les valeurs calculées dans l’identité du poste sont signalées, car leurs caches peuvent être périmés.

Une association à score élevé reste une suggestion. Les postes nouveaux, les unités changées et les prix cibles préexistants ne sont jamais validés automatiquement. Une décision de reprise directe reste un clic explicite de l’utilisateur.

## Décisions reproductibles

Chaque proposition porte une empreinte de ses sources, du repérage et de ses éléments de comparaison. Toute décision contient cette empreinte. Une décision périmée ne peut pas être exportée. Les changements de repérage remettent les décisions à zéro ; une nouvelle association conserve uniquement les décisions dont l’empreinte correspond encore.

Le format `.reprise` est un ZIP contenant trois XLSX et un manifeste JSON. À l’ouverture, les fichiers sont vérifiés puis l’analyse est recalculée. Les décisions dont les empreintes ne correspondent plus sont ignorées. Le dossier n’est pas chiffré et ne prouve pas l’identité de son auteur.

## Écriture ciblée

L’export recalcule l’analyse à partir des fichiers possédés par le Worker. Il exige une décision pour chaque poste : reprise, valeur manuelle ou conservation. Les cellules de prix calculées, masquées, fusionnées ou verrouillées sont exclues des écritures. Un prix est normalisé en décimal, avec au plus 15 chiffres significatifs pour respecter la précision numérique Excel.

L’exporteur modifie les nœuds de cellules autorisés dans les XML du nouveau modèle. Il conserve leurs styles et n’exécute aucune formule. Les valeurs en cache des formules sont retirées et le classeur demande un recalcul complet à l’ouverture. Les formules, leurs attributs et les plages nommées sont conservés. L’archive est recompressée avec des métadonnées temporelles fixes : mêmes originaux et décisions donnent les mêmes octets XLSX.

## Vérificateur structurel

L’exporteur n’est pas sa propre preuve : après sérialisation, un passage distinct relit le résultat et vérifie :

- la même liste de pièces OOXML ;
- les valeurs exactes dans les cellules autorisées ;
- les restrictions d’écriture de la destination ;
- les XML de feuilles sémantiquement identiques après masquage des seules valeurs autorisées et des caches de formules ;
- les propriétés du classeur identiques, sauf les trois attributs de recalcul autorisés ;
- les empreintes identiques des autres pièces du paquet.

Le rapport indique les cellules écrites, les sources de prix, les cellules conservées, les pièces changées/inchangées et les empreintes des fichiers. Modifier ensemble un classeur et un rapport pourrait produire un nouveau dossier cohérent : ce journal n’est ni une signature numérique ni une preuve fournie par un tiers.

Le script `scripts/verify_excel.py` apporte une seconde implémentation de lecture avec openpyxl, pour contrôler les valeurs, styles, fusions et formules lors des vérifications d’interopérabilité.

## Performance

Les nœuds XML sont indexés par adresse avant toute mutation. Reconstruire une liste DOM pour chaque prix provoquait un coût quadratique : sur le fixture de 2 500 postes, l’export contrôlé passait environ 139 secondes. L’indexation le ramène à environ 4,6 secondes sur la machine de mesure. Le repérage d’interface et les coordonnées Excel sont séparés des dépendances XML/ZIP pour ne pas les charger dans le bundle principal.

## Références techniques

- [Microsoft — Working with formulas](https://learn.microsoft.com/en-us/office/open-xml/spreadsheet/working-with-formulas) : distinction entre formule et valeur calculée en cache.
- [fflate](https://github.com/101arrowz/fflate) : compression et décompression.
- [xmldom](https://github.com/xmldom/xmldom) : lecture et sérialisation XML.

La compatibilité revendiquée est le périmètre décrit dans le README. Aucun benchmark ni jeu de tests fini ne remplace des essais sur les modèles réellement utilisés par des entreprises.
