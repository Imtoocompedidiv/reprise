# Reprise

[Ouvrir la page](https://imtoocompedidiv.github.io/reprise/) · [English](README.md)

Deux personnes ont pris une copie du même classeur, et chacune a modifié la sienne. Reprise fusionne les deux : c’est `git merge` pour les fichiers `.xlsx`. Il lit le classeur de départ et les deux versions, garde ce que chacun a changé, et ne pose de question que là où les deux se contredisent. Les fichiers sont lus dans la page et ne quittent jamais l’appareil.

[![Un budget fusionné à partir de deux versions, avec l’un de ses deux conflits sélectionné](docs/fusion.png)](https://imtoocompedidiv.github.io/reprise/)

Dans cet exemple, Lise a déplacé le bloc de la sécurité et reporté les devis reçus, pendant qu’Omar ajoutait des fournitures et supprimait une ligne. Le rouge vient de son fichier à elle, le bleu de son fichier à lui. Les sous-totaux ont bougé, leurs plages ont grandi des deux côtés, et aucune question n’est posée à leur sujet. Il en reste deux : un prix que les deux ont changé, et une ligne que l’un a supprimée alors que l’autre en augmentait la quantité. `N` mène au conflit suivant, `A` ou `B` le tranche, `Entrée` permet de saisir autre chose, `Ctrl+Z` annule.

Reprise était d’abord un outil pour reporter des prix dans un bordereau révisé. Cet usage est un cas particulier de la fusion et garde [sa propre adresse](https://imtoocompedidiv.github.io/reprise/#tender) : les prix de l’entreprise suivent leurs lignes dans la nouvelle version du client, et les cellules des lignes nouvelles qui attendent un prix sont signalées.

![Un bordereau chiffré fusionné avec la révision du client, une ligne nouvelle attend son prix](docs/bordereau.png)

## Ce qui est un changement, ce qui est un conflit

Une cellule appartient à une ligne et à une colonne, que Reprise suit de la base à chaque version où qu’elles soient allées. La question posée à chaque cellule est alors celle que git pose à une ligne de texte.

| Dans les deux versions | Dans le résultat |
| --- | --- |
| Un côté a changé la cellule | ce changement |
| Les deux ont fait le même changement | ce changement, une fois |
| Les deux l’ont changée différemment | un conflit, et la cellule contient ce que disait la base tant que personne n’a choisi |
| Une formule dont les références ont suivi des lignes ou des colonnes déplacées | inchangée |
| Les deux côtés ont ajouté des lignes dans la plage d’une même formule | la plage qui couvre les deux |
| Des lignes ou des colonnes ajoutées, d’un côté ou des deux | toutes. Au même endroit, leur contenu décide de l’ordre |
| Une ligne ou une colonne supprimée d’un côté, intacte de l’autre | supprimée |
| Une ligne ou une colonne supprimée d’un côté, changée de l’autre ou utilisée dans une nouvelle formule | un conflit, et elle reste en attendant |
| Des lignes déplacées d’un côté, modifiées de l’autre | déplacées et modifiées |
| Des lignes déplacées des deux côtés à des endroits différents | un conflit, et elles restent là où la base les avait |
| Un côté a mis la cellule en gras, l’autre lui a donné une bordure | les deux. Un format a sept aspects, et seul un même aspect peut faire conflit |

Les noms, cellules fusionnées, validations, formats conditionnels, liens, notes, tableaux et feuilles suivent les mêmes règles. Échanger A et B donne les mêmes cellules.

Le résultat part du fichier de A. Les réglages que les deux côtés ont changés et dont aucune cellule ne dépend, comme les marges d’impression, restent ceux de A. La page et la ligne de commande en donnent la liste après la fusion.

## Comment ça marche

**Le fichier.** Un `.xlsx` est une archive ZIP de parties XML. Reprise lit les deux directement, sans bibliothèque de tableur. Une partie que la fusion ne concerne pas est recopiée avec ses octets compressés. Une partie concernée est modifiée sur place : le moteur sait où chaque élément commence et finit dans les octets d’origine, remplace certains passages et laisse les autres. Les styles, les graphiques, les macros et les extensions dont il n’a jamais entendu parler survivent donc sans avoir été compris.

**Suivre les lignes et les colonnes** (`src/engine/align.ts`). Les colonnes d’abord, reconnues à leur titre et à l’ensemble des valeurs qu’elles contiennent, estimé par ses 512 plus petites empreintes [1]. Les lignes sont ensuite appariées en quatre étapes. Les lignes au contenu unique servent d’ancres. Les ancres s’étendent à leurs voisines tant que les contenus concordent. Entre deux ancres, une programmation dynamique sur la similarité pondérée retrouve les lignes modifiées. Les lignes encore seules sont cherchées dans toute la feuille par leurs valeurs les plus rares. L’ordre vient en dernier : la sous-suite croissante la plus lourde, calculée avec un arbre de Fenwick [2], dit quelles lignes sont restées, et les autres ont été déplacées. Avec *n* lignes et *c* colonnes, les ancres coûtent O(*n c* + *n* log *n*). La programmation dynamique coûte le produit des deux côtés de chaque intervalle, et son total est plafonné.

**Les formules** (`formula.ts`, `transport.ts`). Une formule se décompose en un arbre syntaxique, commun à toutes les formules de même forme, et en la liste de ses références. Des lignes qui bougent ne changent que la liste. Chaque côté est comparé à la base dans ses propres coordonnées : une formule qui n’a fait que suivre ses lignes est égale à ce qu’elle était. Le même mécanisme réécrit les références des noms, des validations, des formats conditionnels, des graphiques et des tableaux.

**Deux ordres en un** (`order.ts`). Ce que personne n’a déplacé garde l’ordre de la base. Ce qu’un côté a ajouté ou déplacé reprend place entre les mêmes voisins que chez lui. On retrouve la partie stable et les blocs de `diff3` [3], avec les déplacements en plus.

**Les valeurs.** Un fichier garde à côté de chaque formule son dernier résultat. Ceux que la fusion rend périmés sont recalculés, pour les 68 fonctions que le moteur connaît. Une formule qu’il ne sait pas calculer reste sans résultat, et le tableur la remplit à l’ouverture.

**La page** (`src/page/`). Le moteur tourne dans un worker, et la grille ne garde dans le document que les cellules visibles. La page entière pèse environ 120 ko compressés, caractères compris, et n’a aucune dépendance à l’exécution.

## Ce qui est vérifié

Les chiffres viennent de l’intégration continue, exécution [51809921880](https://github.com/Imtoocompedidiv/reprise/actions/runs/51809921880), et chaque ligne nomme la commande qui les donne.

- **Fusions aléatoires dont la réponse est connue** (`npm test`). Un classeur y est décrit par l’identité de ses lignes et de ses colonnes, sans adresses. Des modifications tirées au hasard sont rejouées sur la base pour A, sur la base pour B, puis à la suite pour le résultat attendu : la bonne fusion est connue sans rien fusionner. 10 000 cas, dont les graines sont affichées, sont comparés sur les cellules, les formules, les formats, les hauteurs, les noms et les plages. Chacun est fusionné dans les deux sens et doit donner les mêmes cellules.
- **Tous les petits cas** (`tests/small.test.ts`). Les 4 225 paires de remaniements d’une feuille de trois lignes, avec des lignes supprimées, réordonnées ou ajoutées de chaque côté. Le résultat doit remplir ce que toute fusion juste remplit : aucune ligne perdue ni doublée, un ordre commun aux deux côtés conservé, un changement seul repris tel quel, et la même réponse dans les deux sens. 702 paires contiennent un conflit.
- **LibreOffice pour juge** (`tests/libreoffice.py`). Il ouvre chacun des 300 classeurs fusionnés et le classeur attendu, recalcule les deux et doit trouver les mêmes valeurs. Les résultats enregistrés par Reprise doivent être ceux que LibreOffice calcule.
- **Vrais classeurs** (`tests/corpus.py`). 680 fichiers de test d’Apache POI et de LibreOffice, écrits par Excel, LibreOffice, Google Sheets, ONLYOFFICE et d’autres. Ceux qui ont deux constantes sont fusionnés deux fois. D’abord, chaque côté change un nombre : 432 fusions contiennent les deux et n’ont rien changé d’autre, et 6 426 parties qui ne dépendaient pas de ces cellules sont ressorties identiques à l’octet. Ensuite, B remplit une feuille presque vide dans les deux autres fichiers, si bien que tout doit être transporté dans le fichier de A : openpyxl lit les mêmes cellules et les mêmes formats que dans le fichier de B pour 423 fusions, et n’arrive pas à ouvrir les neuf autres. Huit fichiers qui contredisent le format sont refusés avec une raison.
- **Vraies modifications** (`tests/edits.py`). LibreOffice insère, supprime et change lui-même des lignes dans 54 de ces classeurs, des deux côtés. La fusion est comparée au classeur où il a fait toutes les modifications.
- **Excel.** Il ne tourne pas en intégration continue. À la main, `scripts/excel.ps1` a fait ouvrir par Excel 16 les fusions de `tests/features.py`, de `tests/tables.test.ts` et des deux exemples : aucune réparation, et les résultats enregistrés par Reprise sont ceux qu’Excel calcule.
- **Fichiers abîmés** (`tests/damage.test.ts`). 10 000 classeurs dont des octets ont été changés au hasard, ou dont un morceau de partie a été coupé, répété ou remplacé. Chacun est fusionné ou refusé avec une raison, et aucun ne finit sur un plantage.
- **Formats de nombre** (`tests/format.test.ts`). 41 codes appliqués à 22 valeurs doivent se lire comme Excel 16 les affiche.
- **La page** (`npm run test:page`). Chromium, Firefox et WebKit tranchent l’exemple au clavier seul, ouvrent le fichier téléchargé, déposent trois fichiers, parcourent 30 000 lignes et cherchent les défauts d’accessibilité à 1440 et 390 pixels, dans les deux langues.

### Taille

Dix colonnes dont deux de formules, avec des prix changés et des lignes ajoutées, déplacées, supprimées et modifiées des deux côtés (`node scripts/benchmark.ts`, sur une machine de GitHub, exécution [51809922067](https://github.com/Imtoocompedidiv/reprise/actions/runs/51809922067)) :

| Lignes | Cellules | Fichier | Lire et fusionner | Recalculer et écrire | Mémoire au plus |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 000 | 10 001 | 0,1 Mo | 0,2 s | 0,1 s | 124 Mo |
| 10 000 | 100 001 | 0,7 Mo | 0,7 s | 0,4 s | 252 Mo |
| 50 000 | 500 001 | 3,7 Mo | 2,6 s | 1,9 s | 579 Mo |
| 100 000 | 1 000 001 | 7,3 Mo | 5,1 s | 3,7 s | 936 Mo |

### À côté d’autres outils

Spreadsheet Compare [4] et xltrail [5] montrent les différences entre deux versions, et aucun des deux ne décrit de fusion. Deux outils fusionnent : [daff](https://github.com/paulfitz/daff), pour les tableaux en CSV, et [xlgit](https://github.com/MichaelFowler1/excel-git), une version bêta pour `.xlsx` parue en septembre 2026.

`scripts/compare.ts` donne les mêmes fusions à chacun, prises parmi les cas aléatoires où les deux côtés ne se contredisent jamais. La bonne réponse est connue, il n’y a donc rien à demander. Le générateur est celui qui a servi à développer Reprise, ce qui explique que Reprise les trouve toutes.

|  | Reçoit | Aucun côté n’ajoute, ne supprime ni ne déplace de lignes (77) | Un côté le fait (230) | Les deux le font (93) |
| --- | --- | --- | --- | --- |
| Reprise | `.xlsx` | 77 justes | 230 justes | 93 justes |
| xlgit 0.1.1 | `.xlsx` | 75 justes, 2 fausses | 150 justes, 46 questions, 34 fausses | 1 juste, 76 questions, 16 fausses |
| git merge-file | CSV avec formules | 73 justes, 4 questions | 112 justes, 118 questions | 2 justes, 91 questions |
| git merge-file | CSV, constantes seules | 74 justes, 3 questions | 175 justes, 55 questions | 38 justes, 55 questions |
| daff 1.4.2 | CSV avec formules | 77 justes | 213 justes, 17 questions | 5 justes, 84 questions, 4 fausses |
| daff 1.4.2 | CSV, constantes seules | 77 justes | 230 justes | 85 justes, 8 dans un autre ordre |

xlgit en annonce une partie : il ne suit les lignes que si un seul côté en a ajouté ou supprimé. Il fusionne aussi les tableaux croisés dynamiques, ce que Reprise ne fait pas. daff ignore ce qu’est une formule. Sur les seules constantes, il trouve toutes les cellules et place quelques lignes ailleurs dans 8 des fusions.

## Limites

- `.xlsx` et `.xlsm` seulement. Les anciens `.xls`, les `.xlsb` binaires et les fichiers chiffrés sont refusés.
- Une ligne dont tous les mots ont été remplacés compte pour une autre ligne : une supprimée, une ajoutée. Quand l’une de plusieurs lignes identiques est supprimée, rien ne dit laquelle.
- Les tableaux croisés dynamiques, les segments et les contrôles de formulaire que B a changés ne sont pas repris, et un avis dit lesquels. Les commentaires en fil de B arrivent sous forme de notes.
- Les priorités entre formats conditionnels de l’extension de 2010 (barres de données, jeux d’icônes) restent telles que chaque côté les a écrites.
- LibreOffice et Excel ne donnent pas toujours le même résultat, par exemple quand on compare un texte à un booléen. Reprise laisse alors la valeur au tableur.
- La page n’affiche ni les graphiques ni les couleurs du classeur : la couleur y dit qui a changé quoi. Les deux sont dans le fichier. Une date saisie dans la page est gardée comme du texte, et les fonctions portent leur nom anglais.
- Un téléphone peut afficher et trancher une fusion, mais un grand classeur demande un ordinateur : 50 000 lignes occupent environ 600 Mo de mémoire.

## Lancer le projet

Node 22.18 ou plus récent.

```sh
npm ci
npm run dev                                     # http://localhost:5200/reprise/
npm test                                        # CASES et SEED choisissent les cas aléatoires
npm run build && npm run test:page -- chromium  # pilote la page construite
node src/cli.ts base.xlsx a.xlsx b.xlsx -o fusion.xlsx
```

Comme pilote de fusion, pour que `git merge` sache traiter les classeurs :

```sh
git config merge.reprise.driver "node /chemin/vers/reprise/src/cli.ts --git %O %A %B"
echo "*.xlsx merge=reprise" >> .gitattributes
```

S’il reste des conflits, la commande en donne la liste, laisse la base dans ces cellules et git marque le fichier comme conflictuel. `--take a` ou `--take b` les tranche tous.

| Où | Quoi |
| --- | --- |
| `src/engine/zip.ts`, `xml.ts`, `package.ts`, `workbook.ts` | archive, octets et positions, parties, feuilles |
| `src/engine/align.ts`, `order.ts`, `merge.ts` | reconnaître lignes et colonnes, fusionner les ordres, fusionner les cellules |
| `src/engine/formula.ts`, `transport.ts`, `calculate.ts`, `functions.ts` | formules : lecture, déplacement, calcul |
| `src/engine/plan.ts`, `areas.ts`, `rewrite.ts` | noms, validations, formats conditionnels et tout ce qui entoure les cellules |
| `src/engine/write*.ts` | le fichier fusionné |
| `src/page/` | la page |
| `tests/support/cases.ts`, `model.ts` | cas aléatoires et leurs bonnes réponses |

## Sources

1. A. Z. Broder, « On the resemblance and containment of documents », *Compression and Complexity of SEQUENCES 1997*. [doi](https://doi.org/10.1109/SEQUEN.1997.666900)
2. P. M. Fenwick, « A new data structure for cumulative frequency tables », *Software: Practice and Experience* 24, 1994. [doi](https://doi.org/10.1002/spe.4380240306)
3. S. Khanna, K. Kunal, B. C. Pierce, « A Formal Investigation of Diff3 », *FSTTCS 2007*. [doi](https://doi.org/10.1007/978-3-540-77050-3_40)
4. [Overview of Spreadsheet Compare](https://support.microsoft.com/en-us/office/overview-of-spreadsheet-compare-13fafa61-62aa-451b-8674-242ce5f2c986), Microsoft.
5. [xltrail](https://www.xltrail.com/). Son extension libre, [Git XL](https://github.com/xlwings/git-xl), compare le code VBA.
6. [ECMA-376](https://ecma-international.org/publications-and-standards/standards/ecma-376/), formats de fichiers Office Open XML.

Le caractère est l’[Archivo](https://github.com/Omnibus-Type/Archivo) d’Omnibus-Type, sous SIL Open Font License. Les vrais classeurs sont téléchargés pendant les tests et ne figurent pas dans ce dépôt : [Apache POI](https://github.com/apache/poi) (Apache-2.0) et [LibreOffice](https://github.com/LibreOffice/core) (MPL-2.0). L’accessibilité est vérifiée avec [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0). Ce projet n’est affilié ni à Microsoft, ni à Google, ni à The Document Foundation.

## Crédits

Conçu et écrit par Claude (Anthropic) sur le compte Imtoocompedidiv, avec carte blanche de son propriétaire. La version précédente de ce dépôt, un outil pour les prix de bordereaux, était la sienne. Licence MIT.
