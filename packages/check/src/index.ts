export { analyzeProject, analyzeProgram } from "./analyze";
export type { AnalyzeOptions } from "./analyze";
// The report `--json` prints and the pages `docs` and `explain` print, for a program to read — the MCP
// server above all. The CLI is built on the same three, so the two cannot say different things.
export { reportOf } from "./report";
export type { JsonFinding, JsonReport } from "./jsonReport";
export { docsPage, explainPage } from "./docsCommand";
export type { DocsAnswer } from "./docsCommand";
// Every rule this package runs, as four strings each — what a generator needs to describe them.
// The documentation site's rule tables are built from this, so they cannot drift from the rules.
export { ruleCatalogue } from "./rules";
export type { RuleSummary } from "./rules";
// Every issue `AnalyzeResult` carries, nameable. Two were once missing, so a script written
// against `analyzeProject` — which the reference tells people to write — could type a variable holding a
// context issue but not one holding a duplicate decorator.
export type {
  AnalyzeResult,
  AriaValueIssue,
  AriaWithNoSubjectIssue,
  ArrowFieldIssue,
  AsyncRenderIssue,
  AttributeThatDoesNothingIssue,
  BrowserUrlIssue,
  ClassInsteadOfClassNameIssue,
  ClickWithNoKeyboardPathIssue,
  BrowserReadInTheFirstRenderIssue,
  ClientOnlyRequestReadIssue,
  ClockReadWhileRenderingIssue,
  RefBuiltWhereItCannotBeKeptIssue,
  CachedReadOfAPlainFieldIssue,
  MethodWrittenOverIssue,
  HookUsedOutsideAFieldIssue,
  ContextConsumedAboveItsProviderIssue,
  ControlWithNoLabelIssue,
  FormFieldWithoutWhatTheFormNeedsIssue,
  ResetTheModelDoesNotHearIssue,
  ComputeTakesNoArgumentsIssue,
  StateFieldTheBuildCannotWriteIssue,
  StateHiddenByASubclassIssue,
  InstanceCopiedIssue,
  MarkupHelperInRenderIssue,
  FreshArrayToListIssue,
  ContextIssue,
  DecoratorThatAddsNothingIssue,
  DevGuardAsAnExpressionIssue,
  DomWriteIssue,
  DuplicateDecoratorIssue,
  DuplicateIdIssue,
  DuplicateKeyAmongSiblingsIssue,
  EmptyHeadingOrLinkIssue,
  Findings,
  HeadingSkipsALevelIssue,
  FragmentLinkToNowhereIssue,
  FreshObjectInHookPropsIssue,
  FreshValueFromAWatchSelectorIssue,
  UnknownHookOptionIssue,
  FunctionBuiltInHookPropsIssue,
  DynamicShapeInHookPropsIssue,
  FieldReadBeforeItIsDeclaredIssue,
  FreshObjectInPropsIssue,
  FunctionUsedAsATagIssue,
  ObjectAmongTheChildrenIssue,
  PropsWrittenByTheReceiverIssue,
  LazyImportsThatCollideIssue,
  FunctionBuiltInTheMarkupIssue,
  HeadTagsCollideIssue,
  IntervalWithNoCleanupIssue,
  InteractiveInsideInteractiveIssue,
  LateRequestReadIssue,
  IndexAsKeyIssue,
  LinkWithoutADestinationIssue,
  ListenerAddedByHandIssue,
  MediaWithNoCaptionsIssue,
  NamedOnlyByAPlaceholderIssue,
  OneProviderPerComponentIssue,
  PersistOfALossyValueIssue,
  PositiveTabIndexIssue,
  AccessKeyIssue,
  AriaHiddenOnFocusableIssue,
  PresentationRoleOnFocusableIssue,
  AriaStateWithNoRoleIssue,
  AutocompleteThatFillsNothingIssue,
  MoreThanOneMainIssue,
  LabelThatNamesNothingIssue,
  AriaStateTheRoleDoesNotHaveIssue,
  AriaHiddenAroundSomethingFocusableIssue,
  TableWithNoHeadersIssue,
  LandmarksThatCannotBeToldApartIssue,
  ParentWithAForeignChildIssue,
  AriaThatContradictsTheTagIssue,
  RoleThatFightsTheTagIssue,
  LiveRegionThatContradictsItsRoleIssue,
  ReferenceToAnIdThatIsNotThereIssue,
  RoleMissingRequiredAriaIssue,
  RegionWithNoNameIssue,
  FalseOnABooleanAttributeIssue,
  MisspelledElementPropertyIssue,
  HalfBuiltKeyboardPathIssue,
  ElementHtmlRemovedIssue,
  OptionThatCannotChooseIssue,
  FormValueInTheWrongControlIssue,
  FieldTheUserCannotChangeIssue,
  FieldSetByAnEventIssue,
  RoleTakesNoNameIssue,
  RowWithoutAKeyIssue,
  ServerEnvInSharedCodeIssue,
  StateMutatedInPlaceIssue,
  StateWrittenWhileRenderingIssue,
  TagNeedsItsParentIssue,
  UnguardedAsyncLifecycleIssue,
  UnkeyableMemoizedArgumentIssue,
  UnknownAriaAttributeIssue,
  UnknownRoleIssue,
  UnnamedFrameIssue,
  UnnamedImageIssue,
  LensPathThroughAGapIssue,
  UnexposedEnvReadIssue,
  RowReadsAPlainFieldIssue,
  RowComparesASharedValueIssue,
  ComponentWithoutANameIssue,
  UnserializableStateIssue,
  UnsplittableImportIssue,
  UnwatchedFieldIssue,
  WatchOfAPropThatIsNotThereIssue,
} from "./analyze";
// The composition graph the issues are computed from. A FORMAT rather than an API: it is versioned
// by `schema` and there is no second consumer yet, so nothing here is documented for one.
export type { ComponentGraph, GraphEdge, GraphNode, Where } from "./graph";
// Two readings of that graph, both computed from it alone with no second walk over the source:
// where the app splits and what each piece carries, and what changed between two graphs.
export { splitOf } from "./split";
export type { Split, SplitPoint } from "./split";
export { diffGraphs, refuseToDiff } from "./diff";
export type { GraphDiff } from "./diff";
